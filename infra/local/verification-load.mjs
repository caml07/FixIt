// Bounded, repeatable workload against a dedicated synthetic profile only.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { io } from "../../services/chat/node_modules/socket.io-client/build/esm/index.js";

const origin = "https://localhost:11443";
const prefix = "fixit-verification";
const state = join(process.cwd(), ".gate2-work/verification/runtime");
assert.equal(process.env.FIXIT_LOCAL_PROFILE, "verification");
assert.equal(process.env.FIXIT_LOCAL_STATE, state);
assert.equal(process.env.NODE_EXTRA_CA_CERTS, join(state, "certs/ca.crt"));
const run = async (...args) => (await promisify(execFile)("podman", args, {timeout: 10000})).stdout.trim();
const parts = ["postgres", "mongo", "nats", "auth", "tickets", "chat", "nginx"];
const names = parts.map(part => prefix + "-" + part);
const inventory = JSON.parse(await run("inspect", ...names));
for (const c of inventory) {
  assert.equal(c.Config.Labels["fixit.local-profile"], "verification");
  assert.deepEqual(Object.keys(c.NetworkSettings.Networks), [prefix + "-net"]);
  assert.equal(c.State.Running, true);
  assert.ok(c.HostConfig.Memory > 0 && c.HostConfig.CpuQuota > 0, "Resource limits required");
}
const accounts = JSON.parse(readFileSync(join(state,"accounts.json"),"utf8"));
const users = [], sockets = [];
const checks = [];
function check(label, condition) {
  assert.ok(condition,label);
  checks.push(label);
  console.log("PASS", label);
}
async function request(path, user, {method="GET", body, headers={}}={}) {
  const start = performance.now();
  const r = await fetch(origin + path, {
    method, redirect:"error", signal:AbortSignal.timeout(5000),
    headers:{Origin:origin,...(user?{Cookie:user.cookie}:{}),...(body?{"Content-Type":"application/json"}:{}),...headers},
    body:body?JSON.stringify(body):undefined,
  });
  const payload = r.headers.get("content-type")?.includes("application/json") ? await r.json() : (await r.text(), null);
  return {status:r.status,data:payload?.data,error:payload?.error,headers:r.headers,ms:performance.now()-start};
}
async function login(key,scope) {
  assert.equal(accounts[key]?.email,key+"@example.test");
  const result = await request("/api/v1/auth/login",null,{method:"POST",body:accounts[key]});
  assert.equal(result.status,200,"Synthetic login failed: "+key);
  const cookie=result.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  const user={key,scope,cookie};
  users.push(user);
  const csrf=await request("/api/v1/auth/csrf",user);
  assert.equal(csrf.status,200);
  user.csrf=csrf.data.csrfToken;
  return user;
}
async function mutate(user,path,body) {
  return request(path,user,{method:"POST",body,headers:{"X-CSRF-Token":user.csrf}});
}
async function socketFor(user) {
  const socket=io(origin,{transports:["websocket"],reconnection:false,timeout:5000,extraHeaders:{Cookie:user.cookie,Origin:origin}});
  sockets.push(socket);
  await new Promise((resolve,reject)=>{
    socket.once("connect",resolve);
    socket.once("connect_error",reject);
  });
  return socket;
}
const percentile=(values,p)=>Number([...values].sort((a,b)=>a-b)[Math.ceil(values.length*p)-1].toFixed(2));
function metrics(values) {return {count:values.length,p50Ms:percentile(values,.5),p95Ms:percentile(values,.95),p99Ms:percentile(values,.99),maxMs:percentile(values,1)};}
const resourceSamples=[];
async function sample() {
  const rows=JSON.parse(await run("stats","--no-stream","--format","json",...names));
  assert.equal(rows.length,names.length);
  resourceSamples.push(rows.map(row=>({name:row.name,cpuPercent:Number.parseFloat(row.cpu_percent),memPercent:Number.parseFloat(row.mem_percent),memUsage:row.mem_usage})));
}
let report;
try {
  const reporter=await login("reporter","mine"), agent=await login("agent","assigned"), other=await login("other","mine");
  await login("agent2","assigned"); await login("admin","all");
  for(let i=1;i<=5;i++) await login("load"+i,"mine");
  check("ten distinct synthetic identities",users.length===10);
  const categories=await request("/api/v1/categories",reporter);
  assert.equal(categories.status,200);
  assert.ok(categories.data.items[0]?.code);
  const created=await mutate(reporter,"/api/v1/tickets",{title:"Bounded verification workload",description:"Synthetic sustained HTTP and WSS regression.",category:categories.data.items[0].code,reporterUrgency:"NORMAL"});
  assert.equal(created.status,201);
  const ticketId=created.data.id;
  const path="/api/v1/tickets/"+ticketId;
  const claimed=await mutate(agent,path+"/claim");
  assert.equal(claimed.status,200);
  const sender=await socketFor(reporter), recipient=await socketFor(agent), foreign=await socketFor(other);
  const joinRoom=(socket)=>socket.timeout(5000).emitWithAck("ticket:join",{ticketId});
  check("reporter and assigned agent join", (await joinRoom(sender)).ok && (await joinRoom(recipient)).ok);
  check("other reporter cannot join", !(await joinRoom(foreign)).ok);
  const send=(socket,body,clientMessageId=randomUUID(),extra={})=>socket.timeout(5000).emitWithAck("chat:send",{ticketId,body,clientMessageId,...extra});
  check("other reporter cannot send", !(await send(foreign,"denied")).ok);
  check("forged sender ID rejected", !(await send(sender,"denied",randomUUID(),{senderId:randomUUID()})).ok);
  const spoof=await request("/internal/v1/tickets/chat-snapshot",other,{headers:{"X-Forwarded-For":"192.0.2.1","CF-Connecting-IP":"192.0.2.2","X-Real-IP":"192.0.2.3"}});
  check("spoofed proxy headers cannot expose internal endpoint",spoof.status===404);
  const unauthorized=await request(path,other,{headers:{"X-Forwarded-For":"192.0.2.1","CF-Connecting-IP":"192.0.2.2","X-Role":"ADMIN"}});
  check("spoofed peer and role do not bypass ownership",unauthorized.status===404);

  let foreignMessages=0;
  foreign.on("chat:message",()=>foreignMessages++);
  const http=[], statuses={}, messageDelivery=[], messageAck=[];
  const rounds=120;
  const start=performance.now();
  for(let round=0;round<rounds;round++){
    const batch=users.map((user,index)=>{
      const endpoint=round%3===0?"/api/v1/categories":(round%3===1 && index<2?path+"/messages":"/api/v1/tickets?scope="+user.scope);
      return request(endpoint,user);
    });
    if(round%6===0){
      const clientMessageId=randomUUID(), sentAt=performance.now();
      const received=new Promise((resolve,reject)=>{
        const timeout=setTimeout(()=>{recipient.off("chat:message",listener);reject(new Error("Message delivery timed out"));},5000);
        function listener(message){
          if(message.clientMessageId!==clientMessageId)return;
          clearTimeout(timeout);recipient.off("chat:message",listener);
          messageDelivery.push(performance.now()-sentAt);resolve(message);
        }
        recipient.on("chat:message",listener);
      });
      const [ack,message]=await Promise.all([send(sender,"Synthetic load message "+round,clientMessageId).then(ack=>{messageAck.push(performance.now()-sentAt);return ack;}),received]);
      assert.equal(ack.ok,true);
      assert.equal(ack.data.messageId,message.id);
    }
    for(const result of await Promise.all(batch)){
      http.push(result.ms);statuses[result.status]=(statuses[result.status]??0)+1;
    }
    if(round%10===0) await sample();
    await delay(Math.max(0,start+(round+1)*1000-performance.now()));
  }
  const durationSeconds=Number(((performance.now()-start)/1000).toFixed(2));
  check("1200 successful HTTPS reads",statuses[200]===1200 && http.length===1200);
  check("20 matching WSS deliveries and ACKs",messageDelivery.length===20 && messageAck.length===20);
  check("foreign socket received no messages",foreignMessages===0);
  const history=await request(path+"/messages",reporter);
  check("history contains 20 persisted messages",history.status===200 && history.data.items.length===20);
  check("other reporter denied history",(await request(path+"/messages",other)).status===404);
  const logout=await mutate(reporter,"/api/v1/auth/logout");
  check("reporter logout revokes session",logout.status===204 && (await request("/api/v1/auth/me",reporter)).status===401);
  check("revoked connected socket cannot send",!(await send(sender,"denied after logout")).ok);
  const latest=JSON.parse(await run("inspect",...names));
  check("all seven containers alive without OOM",latest.every(c=>c.State.Running&&!c.State.OOMKilled));
  const resources=names.map(name=>{
    const rows=resourceSamples.flat().filter(row=>row.name===name);
    const peak=rows.reduce((a,b)=>a.memPercent>b.memPercent?a:b);
    return {name,observedCpuPercent:Math.max(...rows.map(r=>r.cpuPercent)),observedMemPercent:peak.memPercent,observedMemUsage:peak.memUsage};
  });
  report={users:users.length,rounds,durationSeconds,http:metrics(http),statuses,messageDelivery:metrics(messageDelivery),messageAck:metrics(messageAck),resources,sampleCount:resourceSamples.length,checks};
  console.log("RESULT",JSON.stringify(report));
  mkdirSync(join(state,"evidence"),{recursive:true,mode:0o700});
  writeFileSync(join(state,"evidence","sustained-load-"+Date.now()+".json"),JSON.stringify(report,null,2)+"\n",{mode:0o600,flag:"wx"});
  assert.ok(report.http.p95Ms<=1000 && report.messageDelivery.p95Ms<=2000,"NFR-010 local objectives missed");
} finally {
  for(const socket of sockets) socket.disconnect();
  for(const user of users){
    try{
      const result=await mutate(user,"/api/v1/auth/logout");
      assert.ok([204,401].includes(result.status));
    }catch{console.warn("Synthetic session cleanup not confirmed:",user.key);}
  }
}
