// Read-only legacy demo verification, except isolated synthetic login/logout.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { connect } from "../../services/tickets/node_modules/@nats-io/transport-node/lib/mod.js";
import { jetstreamManager } from "../../services/tickets/node_modules/@nats-io/jetstream/lib/mod.js";

const [mode, prefix, suppliedState] = process.argv.slice(2);
assert.ok(["broker", "api"].includes(mode));
assert.ok(["fixit-integration", "fixit-demo-candidate"].includes(prefix));
const state = resolve(suppliedState);
const expected = resolve(".gate2-work", prefix === "fixit-demo-candidate" || mode === "api" ? "demo-migrated/runtime" : "local-stack/runtime");
assert.equal(state, expected);
assert.equal(process.env.NODE_EXTRA_CA_CERTS, join(state, "certs/ca.crt"));
const run = (...args) => execFileSync("podman", args, {encoding:"utf8", timeout:15000, stdio:["ignore","pipe","pipe"]}).trim();
async function broker() {
  const port = run("port", prefix + "-nats", "4222/tcp").split(":").at(-1);
  const token = readFileSync(join(state,"chat.env"),"utf8").match(/^CHAT_NATS_TOKEN=(.+)$/m)?.[1];
  const nc = await connect({servers:"tls://localhost:"+port,token,tls:{},timeout:5000,reconnect:false});
  try {
    const manager = await jetstreamManager(nc);
    const s = await manager.streams.info("FIXIT_TICKET_EVENTS");
    const c = await manager.consumers.info("FIXIT_TICKET_EVENTS","chat-ticket-projection-v1");
    return {messages:s.state.messages,lastSeq:s.state.last_seq,ack:c.ack_floor.stream_seq,pending:c.num_pending,ackPending:c.num_ack_pending};
  } finally { await nc.close(); }
}
if (mode === "broker") {
  console.log(JSON.stringify(await broker()));
} else {
  const origin = "https://localhost:8443";
  const accounts = JSON.parse(readFileSync(join(state,"accounts.json"),"utf8"));
  const sessions = [];
  async function request(path, cookie, options={}) {
    const r = await fetch(origin+path,{redirect:"error",signal:AbortSignal.timeout(15000),...options,
      headers:{Origin:origin,...(cookie?{Cookie:cookie}:{}),...options.headers}});
    const data = r.headers.get("content-type")?.includes("application/json") ? (await r.json()).data : Buffer.from(await r.arrayBuffer());
    return {status:r.status,data,cookie:r.headers.get("set-cookie")?.split(";")[0]};
  }
  async function get(path,cookie) {
    const r=await request(path,cookie);
    assert.equal(r.status,200,"Expected readable API resource");
    return r.data;
  }
  async function login(key) {
    assert.equal(accounts[key].email,key+"@example.test");
    const r=await request("/api/v1/auth/login",null,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(accounts[key])});
    assert.equal(r.status,200,"Synthetic login failed"); assert.ok(r.cookie);
    sessions.push(r.cookie);return r.cookie;
  }
  try {
    const reporter=await login("reporter");
    await get("/api/v1/auth/me",reporter);
    const list=await get("/api/v1/tickets?scope=mine",reporter);
    const ticket=list.items.find(t=>t.status==="CLOSED");
    assert.ok(ticket,"Expected historical closed synthetic ticket");
    const path="/api/v1/tickets/"+ticket.id;
    const detail=await get(path,reporter);
    const history=await get(path+"/messages",reporter);
    const timeline=await get(path+"/events",reporter);
    assert.ok(history.items.length>0 && timeline.items.length>0 && detail.attachments.length>0);
    const file=await get(path+"/attachments/"+detail.attachments[0].id,reporter);
    assert.ok(Buffer.isBuffer(file)&&file.length>0);
    const other=await login("other");
    assert.ok([403,404].includes((await request(path,other)).status));
    assert.equal(run("exec",prefix+"-postgres","psql","-X","-U","postgres","-Atc","SELECT count(*) FROM tickets.outbox WHERE published_at IS NULL"),"0");
    const b=await broker();
    assert.equal(b.lastSeq,b.ack);assert.equal(b.pending,0);assert.equal(b.ackPending,0);
    console.log("PASS synthetic login, historical ticket, messages, timeline, attachment SHA-256",createHash("sha256").update(file).digest("hex"),"other-reporter denial, outbox and durable ack");
  } finally {
    for(const cookie of sessions) {
      try {
        const csrf=(await request("/api/v1/auth/csrf",cookie)).data?.csrfToken;
        if(csrf) await request("/api/v1/auth/logout",cookie,{method:"POST",headers:{"X-CSRF-Token":csrf}});
      } catch {}
    }
  }
}
