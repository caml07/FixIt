// Recovery-only fixture. Recreate only labelled containers in the isolated profile.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { connect } from "../../services/tickets/node_modules/@nats-io/transport-node/lib/mod.js";
import { jetstreamManager } from "../../services/tickets/node_modules/@nats-io/jetstream/lib/mod.js";

assert.equal(process.env.FIXIT_LOCAL_PROFILE, "recovery");
const state = resolve(".gate2-work/recovery/runtime");
assert.equal(process.env.FIXIT_LOCAL_STATE, state);
assert.equal(process.env.NODE_EXTRA_CA_CERTS, join(state,"certs/ca.crt"));
const origin = "https://localhost:9443";
const prefix = "fixit-recovery";
const fixtures = JSON.parse(readFileSync(join(state,"accounts.json"),"utf8"));
const run = (...args) => execFileSync("podman", args, { encoding:"utf8", timeout:60000, stdio:["ignore","pipe","pipe"] }).trim();
const parts = ["postgres","mongo","nats","tickets"];
for (const part of parts) {
  assert.equal(run("inspect","--format",'{{index .Config.Labels "fixit.local-profile"}}',prefix+"-"+part),"recovery");
}
for (const part of ["postgres","mongo","nats","attachments"]) {
  assert.equal(run("volume","inspect","--format",'{{index .Labels "fixit.local-profile"}}',prefix+"-"+part+"-data"),"recovery");
}
const sessions = [];
async function request(path, cookie, options = {}) {
  const start = performance.now();
  const r = await fetch(origin+path, { redirect:"error", signal:AbortSignal.timeout(8000), ...options, headers:{Origin:origin,...(cookie?{Cookie:cookie}:{}),...options.headers} });
  const data = r.headers.get("content-type")?.includes("application/json") ? (await r.json()).data : Buffer.from(await r.arrayBuffer());
  return {status:r.status,data,headers:r.headers,ms:performance.now()-start};
}
async function login(key) {
  assert.equal(fixtures[key].email,key+"@example.test");
  const r=await request("/api/v1/auth/login",null,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(fixtures[key])});
  assert.equal(r.status,200);
  const cookie=r.headers.get("set-cookie").split(";")[0];
  sessions.push(cookie);
  return cookie;
}
async function until(fn,label) {
  const start=performance.now();
  for(let i=0;i<60;i++) {
    try { const value=await fn(); if(value) return Math.round(performance.now()-start); } catch {}
    await delay(500);
  }
  throw Error(label+" did not recover");
}
async function brokerState() {
  const port=run("port",prefix+"-nats","4222/tcp").split(":").at(-1);
  const token=readFileSync(join(state,"chat.env"),"utf8").match(/^CHAT_NATS_TOKEN=(.+)$/m)?.[1];
  assert.ok(token);
  const nc=await connect({servers:"tls://localhost:"+port, token, tls:{}, timeout:2000,reconnect:false});
  try {
    const manager=await jetstreamManager(nc);
    const stream=await manager.streams.info("FIXIT_TICKET_EVENTS");
    const consumer=await manager.consumers.info("FIXIT_TICKET_EVENTS","chat-ticket-projection-v1");
    return {messages:stream.state.messages, lastSeq:stream.state.last_seq, ack:consumer.ack_floor.stream_seq};
  } finally {await nc.close();}
}
const specifications = {
  postgres:["--env-file",join(state,"postgres.env"),"-p","127.0.0.1::5432","-v",prefix+"-postgres-data:/var/lib/postgresql/data","docker.io/library/postgres:17-alpine"],
  mongo:["--env-file",join(state,"mongo.env"),"-v",prefix+"-mongo-data:/data/db","-v",join(state,"mongo-init.js")+":/docker-entrypoint-initdb.d/01-chat.js:ro,Z","docker.io/library/mongo:8.0"],
  nats:["-p","127.0.0.1::4222","-v",prefix+"-nats-data:/data","-v",join(state,"nats.conf")+":/etc/nats/nats-server.conf:ro,Z","-v",join(state,"nats-tls")+":/etc/nats/certs:ro,Z","docker.io/library/nats:2.14.10-alpine"],
  tickets:["--env-file",join(state,"tickets.env"),"-v",prefix+"-attachments-data:/var/lib/fixit/attachments:U","-v",join(state,"tickets-trust/ca.crt")+":/run/fixit/ca.crt:ro,Z","localhost/fixit-integration-tickets"],
};
function recreate(part) {
  const name=prefix+"-"+part;
  assert.equal(run("inspect","--format",'{{index .Config.Labels "fixit.local-profile"}}',name),"recovery");
  const old=run("inspect","--format","{{.Id}}",name);
  run("rm","-f",name);
  const fresh=run("run","-d","--name",name,"--label","fixit.local-integration=true","--label","fixit.local-profile=recovery","--network",prefix+"-net","--network-alias",part,...specifications[part]);
  assert.notEqual(fresh,old);
}
try {
  const reporter=await login("reporter");
  const list=await request("/api/v1/tickets?scope=mine",reporter);
  assert.equal(list.status,200);
  const ticket=list.data.items.find(t=>t.status==="CLOSED");
  assert.ok(ticket,"Run recovery browser smoke first");
  const path="/api/v1/tickets/"+ticket.id;
  async function snapshot() {
    const detail=await request(path,reporter);
    const history=await request(path+"/messages",reporter);
    const timeline=await request(path+"/events",reporter);
    assert.equal(detail.status,200);assert.equal(history.status,200);assert.equal(timeline.status,200);
    const attachment=detail.data.attachments[0];
    assert.ok(attachment);
    const file=await request(path+"/attachments/"+attachment.id,reporter);
    assert.equal(file.status,200);
    assert.ok(Buffer.isBuffer(file.data));
    return {detail:detail.data,history:history.data,timeline:timeline.data,fileHash:createHash("sha256").update(file.data).digest("hex")};
  }
  const before=await snapshot();
  const broker=await brokerState();
  assert.ok(broker.messages>=6);
  // Controlled outage: only this recovery Tickets container.
  run("stop",prefix+"-tickets");
  const unavailable=await request(path,reporter);
  assert.ok([502,503,504].includes(unavailable.status), "No successful response during outage");
  recreate("tickets");
  const ticketsMs=await until(async()=> (await request(path,reporter)).status===200,"Tickets");
  console.log("PASS Tickets outage denied",unavailable.status,"recreated; recovery ms",ticketsMs);
  recreate("postgres");
  const pgMs=await until(async()=> (await request(path,reporter)).status===200,"PostgreSQL");
  console.log("PASS PostgreSQL recreated; recovery ms",pgMs);
  recreate("mongo");
  const mongoMs=await until(async()=> (await request(path+"/messages",reporter)).status===200,"MongoDB");
  console.log("PASS MongoDB recreated; recovery ms",mongoMs);
  recreate("nats");
  const natsMs=await until(async()=> {
    const current=await brokerState();
    return current.messages===broker.messages && current.lastSeq===broker.lastSeq && current.ack>=broker.ack;
  },"JetStream durable");
  console.log("PASS JetStream recreated; durable state preserved; recovery ms",natsMs);
  assert.deepEqual(await snapshot(),before);
  const pending=run("exec",prefix+"-postgres","psql","-X","-U","postgres","-Atc","SELECT count(*) FROM tickets.outbox WHERE published_at IS NULL");
  assert.equal(pending,"0");
  console.log("PASS identical ticket, timeline, messages, attachment SHA-256 and session after recreation; outbox pending 0");
  // Controlled read-only workload: five distinct users, two requests per user per second.
  const identities=[[reporter,"mine"],[await login("other"),"mine"],[await login("agent"),"assigned"],[await login("agent2"),"assigned"],[await login("admin"),"all"]];
  const times=[],statusCounts={};
  const start=performance.now();
  for(let round=0;round<60;round++){
    const batch=await Promise.all(identities.map(([cookie,scope])=>request("/api/v1/tickets?scope="+scope,cookie)));
    for(const r of batch){times.push(r.ms);statusCounts[r.status]=(statusCounts[r.status]??0)+1;}
    await delay(Math.max(0,500-(performance.now()-start-round*500)));
  }
  times.sort((a,b)=>a-b);
  const percentile=p=>Number(times[Math.ceil(times.length*p)-1].toFixed(2));
  console.log("LOAD",JSON.stringify({users:5,requests:times.length,statusCounts,durationSeconds:Number(((performance.now()-start)/1000).toFixed(2)),p50Ms:percentile(.5),p95Ms:percentile(.95),p99Ms:percentile(.99),maxMs:percentile(1)}));
  assert.equal(statusCounts[200],300);
}finally{
  for(const cookie of sessions){
    try{const csrf=(await request("/api/v1/auth/csrf",cookie)).data?.csrfToken;if(csrf)await request("/api/v1/auth/logout",cookie,{method:"POST",headers:{"X-CSRF-Token":csrf}});}catch{}
  }
}
