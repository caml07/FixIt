// Bounded local-only regression and read workload. Uses independent synthetic fixtures, never Admin.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";

const origin = "https://localhost:8443";
const state = process.env.FIXIT_LOCAL_STATE;
assert.ok(state && process.env.NODE_EXTRA_CA_CERTS, "Local state and trusted test CA required");
const accounts = JSON.parse(readFileSync(join(state,"accounts.json"),"utf8"));
const sessions = [];
async function request(path, {cookie, csrf, body, method="GET", requestOrigin=origin}={}) {
  const start = performance.now();
  const response = await fetch(origin+path,{method,redirect:"error",signal:AbortSignal.timeout(5000),headers:{
    Origin:requestOrigin, ...(cookie?{Cookie:cookie}:{}), ...(csrf?{"X-CSRF-Token":csrf}:{}), ...(body?{"Content-Type":"application/json"}:{})
  },body:body?JSON.stringify(body):undefined});
  const contentType = response.headers.get("content-type") ?? "";
  const data = contentType.includes("application/json") ? await response.json() : (await response.text(), null);
  return {status:response.status,data:data?.data,headers:response.headers,ms:performance.now()-start};
}
async function login(key) {
  const fixture=accounts[key];
  assert.ok(fixture?.email===key+"@example.test","Unexpected fixture identifier");
  const response=await request("/api/v1/auth/login",{method:"POST",body:fixture});
  assert.equal(response.status,200,`Fixture ${key} cannot sign in`);
  assert.equal(response.data.mustChangePassword,false);
  const cookie=response.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  sessions.push(cookie);
  return cookie;
}
try {
  const reporter=await login("reporter"), other=await login("other"), agent=await login("agent");
  const csrf=(await request("/api/v1/auth/csrf",{cookie:reporter})).data.csrfToken;
  const otherCsrf=(await request("/api/v1/auth/csrf",{cookie:other})).data.csrfToken;
  const list=await request("/api/v1/tickets?scope=mine&limit=5",{cookie:reporter});
  assert.equal(list.status,200);
  const ticket=list.data.items[0];
  assert.ok(ticket?.id,"Run the synthetic ticket smoke first");
  const path="/api/v1/tickets/"+ticket.id;
  const detail=await request(path,{cookie:reporter});
  assert.equal(detail.status,200);
  const version=detail.data.version;
  const cases=[
    ["anonymous",path,{},401],
    ["ownership",path,{cookie:other},404],
    ["history ownership",path+"/messages",{cookie:other},404],
    ["timeline ownership",path+"/events",{cookie:other},404],
    ["admin boundary","/api/v1/admin/users",{cookie:reporter},403],
    ["scope","/api/v1/tickets?scope=all",{cookie:reporter},403],
    ["cursor validation","/api/v1/tickets?scope=mine&cursor=invalid",{cookie:reporter},422],
    ["scalar query validation","/api/v1/tickets?scope=mine&limit=not-a-number",{cookie:reporter},422],
    ["object instead of scalar",path,{cookie:reporter,csrf,method:"PATCH",body:{title:{unexpected:"object"},expectedVersion:version}},422],
    ["overposting priority",path,{cookie:reporter,csrf,method:"PATCH",body:{title:"Synthetic rejected edit",effectivePriority:"P1_CRITICAL",expectedVersion:version}},422],
    ["foreign CSRF",path,{cookie:reporter,csrf:otherCsrf,method:"PATCH",body:{title:"Synthetic rejected edit",expectedVersion:version}},403],
    ["foreign origin",path,{cookie:reporter,csrf,requestOrigin:"https://invalid.example",method:"PATCH",body:{title:"Synthetic rejected edit",expectedVersion:version}},403],
    ["cross-owner mutation",path,{cookie:other,csrf:otherCsrf,method:"PATCH",body:{title:"Synthetic rejected edit",expectedVersion:version}},404],
    ["internal boundary","/internal/v1/auth/ready",{cookie:reporter},404],
  ];
  for(const [name,url,options,expected] of cases){
    const actual=await request(url,options);
    assert.equal(actual.status,expected,name);
    console.log("PASS",name,actual.status);
  }
  assert.equal((await request(path,{cookie:reporter})).data.version,version);
  const timings=[];
  const statuses={};
  const paths=[[reporter,"/api/v1/tickets?scope=mine"],[other,"/api/v1/tickets?scope=mine"],[agent,"/api/v1/tickets?scope=assigned"]];
  const start=performance.now();
  // Three concurrent users, 20 rounds, at most three reads each second.
  for(let round=0;round<20;round++){
    const results=await Promise.all(paths.map(([cookie,url])=>request(url,{cookie})));
    for(const result of results){timings.push(result.ms);statuses[result.status]=(statuses[result.status]??0)+1;}
    await delay(Math.max(0,1000-(performance.now()-start-round*1000)));
  }
  timings.sort((a,b)=>a-b);
  const percentile=p=>Number(timings[Math.ceil(timings.length*p)-1].toFixed(2));
  console.log(JSON.stringify({requests:timings.length,statuses,durationSeconds:Number(((performance.now()-start)/1000).toFixed(2)),p50Ms:percentile(.5),p95Ms:percentile(.95),maxMs:percentile(1)}));
  assert.equal(statuses[200],60);
}finally{
  for(const cookie of sessions){
    try {const csrf=(await request("/api/v1/auth/csrf",{cookie})).data?.csrfToken; if(csrf)await request("/api/v1/auth/logout",{cookie,csrf,method:"POST"});}catch{/* sessions expire naturally */}
  }
}
