// Controlled dependency outage against only the dedicated verification stack.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
const origin="https://localhost:11443";
const state=join(process.cwd(),".gate2-work/verification/runtime");
assert.equal(process.env.FIXIT_LOCAL_PROFILE,"verification");
assert.equal(process.env.FIXIT_LOCAL_STATE,state);
assert.equal(process.env.NODE_EXTRA_CA_CERTS,join(state,"certs/ca.crt"));
const name="fixit-verification-tickets";
const run=(...args)=>execFileSync("podman",args,{encoding:"utf8",timeout:45000,stdio:["ignore","pipe","pipe"]}).trim();
function guard() {
  const c=JSON.parse(run("inspect",name))[0];
  assert.equal(c.Config.Labels["fixit.local-profile"],"verification");
  assert.deepEqual(Object.keys(c.NetworkSettings.Networks),["fixit-verification-net"]);
  return c;
}
assert.ok(guard().State.Running);
const fixture=JSON.parse(readFileSync(join(state,"accounts.json"),"utf8")).reporter;
assert.equal(fixture.email,"reporter@example.test");
let cookie,csrf,stopped=false;
async function req(path,body,method="GET",timeout=35000) {
  const r=await fetch(origin+path,{method,redirect:"error",signal:AbortSignal.timeout(timeout),
    headers:{Origin:origin,...(cookie?{Cookie:cookie}:{}),...(csrf?{"X-CSRF-Token":csrf}:{}),...(body?{"Content-Type":"application/json"}:{})},
    body:body?JSON.stringify(body):undefined});
  const json=r.headers.get("content-type")?.includes("application/json");
  const data=json?(await r.json()).data:(await r.text(),null);
  return {status:r.status,json:Boolean(json),data,cookie:r.headers.get("set-cookie")?.split(";")[0]};
}
try {
  const login=await req("/api/v1/auth/login",fixture,"POST");
  assert.equal(login.status,200); cookie=login.cookie;assert.ok(cookie);
  csrf=(await req("/api/v1/auth/csrf")).data.csrfToken;
  const list=await req("/api/v1/tickets?scope=mine");
  assert.equal(list.status,200);
  const path="/api/v1/tickets/"+list.data.items[0].id;
  const baseline=await req(path);assert.equal(baseline.status,200);
  guard(); stopped=true;
  run("stop","--time","30",name);
  assert.equal(guard().State.ExitCode,0);
  assert.equal((await req("/health")).status,200);
  const outage=await req(path);
  assert.ok([502,503,504].includes(outage.status));
  const chat=await req(path+"/messages");
  assert.ok([502,503,504].includes(chat.status));
  console.log("PASS gateway liveness and fail-closed",{tickets:outage.status,ticketsJson:outage.json,chat:chat.status,chatJson:chat.json});
  run("start",name);stopped=false;
  let recovered;
  for(let i=0;i<12;i++){
    const r=await req(path,undefined,"GET",6000).catch(()=>null);
    if(r?.status===200){recovered=r;break;}
    await delay(1000);
  }
  assert.ok(recovered,"Tickets did not recover");
  assert.deepEqual(recovered.data,baseline.data);
  console.log("PASS read reconciles identical state after dependency recovery");
}finally{
  if(stopped){guard();run("start",name);}
  if(cookie&&csrf){
    const logout=await req("/api/v1/auth/logout",undefined,"POST").catch(()=>null);
    if(logout?.status!==204)console.warn("Synthetic logout not confirmed");
  }
}
