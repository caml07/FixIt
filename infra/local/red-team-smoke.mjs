// Authorized local-only, bounded regression. No account changes or destructive payloads.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
const verification = process.env.FIXIT_LOCAL_PROFILE === "verification";
const origin = verification ? "https://localhost:11443" : "https://localhost:8443";
const foreignOrigin = "https://untrusted.invalid";
const state = process.env.FIXIT_LOCAL_STATE;
if (verification) {
  assert.equal(state, join(process.cwd(), ".gate2-work/verification/runtime"));
  assert.equal(process.env.NODE_EXTRA_CA_CERTS, join(state, "certs/ca.crt"));
}
assert.ok(state && process.env.NODE_EXTRA_CA_CERTS, "Local fixture directory and CA required");
const fixtures = JSON.parse(readFileSync(join(state, "accounts.json"), "utf8"));
const sessions = [];
let checks = 0;
async function request(path, { method = "GET", cookie, csrf, body, headers = {}, requestOrigin = origin } = {}) {
  const response = await fetch(origin + path, {
    method, redirect: "manual", signal: AbortSignal.timeout(5000),
    headers: { Origin: requestOrigin, ...(cookie ? { Cookie: cookie } : {}), ...(csrf ? { "X-CSRF-Token": csrf } : {}), ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const raw = await response.text();
  const data = response.headers.get("content-type")?.includes("application/json") ? JSON.parse(raw) : undefined;
  return { status: response.status, headers: response.headers, data: data?.data, error: data?.error };
}
function check(name, assertion) {
  assertion();
  checks++;
  console.log("PASS", name);
}
async function login(key) {
  const fixture = fixtures[key];
  assert.equal(fixture.email, key + "@example.test");
  const result = await request("/api/v1/auth/login", { method: "POST", body: fixture });
  assert.equal(result.status, 200);
  assert.equal(result.data.mustChangePassword, false);
  const header = result.headers.get("set-cookie");
  assert.ok(header);
  check("cookie flags " + key, () => {
    assert.match(header, /^__Host-fixit_session=/);
    for (const flag of [/;\s*HttpOnly\b/i, /;\s*Secure\b/i, /;\s*SameSite=Strict\b/i, /;\s*Path=\/(?:;|$)/i]) assert.match(header, flag);
    assert.doesNotMatch(header, /;\s*Domain=/i);
  });
  const cookie = header.split(";")[0];
  sessions.push(cookie);
  return cookie;
}
try {
  const reporter = await login("reporter");
  const other = await login("other");
  const csrf = (await request("/api/v1/auth/csrf", { cookie: reporter })).data.csrfToken;
  const listing = await request("/api/v1/tickets?scope=mine&limit=5", { cookie: reporter });
  assert.equal(listing.status, 200);
  const id = listing.data.items[0]?.id;
  assert.ok(id);
  const path = "/api/v1/tickets/" + id;
  const before = await request(path, { cookie: reporter });
  assert.equal(before.status, 200);
  for (const target of ["/api/v1/auth/me", "/api/v1/auth/csrf", path, path + "/events", path + "/messages"]) {
    for (const method of ["GET", "OPTIONS"]) {
      const result = await request(target, { method, cookie: reporter, requestOrigin: foreignOrigin, headers: method === "OPTIONS" ? { "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "x-csrf-token" } : {} });
      check("foreign origin " + method + " " + target.replace(id, ":ticketId"), () => {
        assert.notEqual(result.headers.get("access-control-allow-origin"), foreignOrigin);
        assert.notEqual(result.headers.get("access-control-allow-origin"), "*");
        assert.notEqual(result.headers.get("access-control-allow-credentials"), "true");
      });
    }
  }
  const home = await request("/");
  check("gateway security headers", () => {
    assert.equal(home.headers.get("x-content-type-options"), "nosniff");
    assert.equal(home.headers.get("x-frame-options"), "DENY");
    assert.ok(home.headers.get("referrer-policy"));
  });
  const fake = randomUUID();
  for (const subresource of ["", "/events", "/messages"]) {
    const denied = await request(path + subresource, { cookie: other });
    const absent = await request("/api/v1/tickets/" + fake + subresource, { cookie: other });
    check("indistinguishable missing/foreign " + (subresource || "detail"), () => {
      assert.equal(denied.status, 404);
      assert.equal(absent.status, 404);
      assert.equal(denied.error.code, absent.error.code);
    });
  }
  for (const query of ["limit=" + encodeURIComponent("1'"), "limit=" + encodeURIComponent("1 OR 1=1"), "cursor=" + encodeURIComponent(JSON.stringify({unexpected:"object"}))]) {
    const result = await request("/api/v1/tickets?scope=mine&" + query, { cookie: reporter });
    check("non-scalar/SQL-like query rejected", () => { assert.equal(result.status, 422); assert.equal(result.data, undefined); });
  }
  for (const body of [{ email: { $ne: null }, password: fake }, { email: fake + "@example.test", password: { $ne: null } }]) {
    const result = await request("/api/v1/auth/login", { method: "POST", body });
    check("structured login rejected", () => { assert.equal(result.status, 422); assert.equal(result.headers.get("set-cookie"), null); });
  }
  const wrongOrigin = await request(path, { cookie: reporter, csrf, method:"PATCH", requestOrigin:foreignOrigin, body:{title:"Rejected test",expectedVersion:before.data.version} });
  check("cross-origin mutation blocked", () => assert.equal(wrongOrigin.status,403));
  const wrongField = await request(path,{cookie:reporter,csrf,method:"PATCH",body:{title:{ $ne:null },expectedVersion:before.data.version}});
  check("operator object rejected",()=>assert.equal(wrongField.status,422));
  const after = await request(path,{cookie:reporter});
  check("ticket unchanged",()=>assert.deepEqual(after.data,before.data));
  for (const endpoint of ["/internal/v1/auth/ready","/internal/v1/tickets/chat-snapshot"]) {
    const result=await request(endpoint,{cookie:reporter});
    check("private route not published",()=>assert.equal(result.status,404));
  }
  console.log("PASS", checks, "bounded security checks; no credential values logged");
} finally {
  for (const cookie of sessions) {
    const csrf = (await request("/api/v1/auth/csrf", { cookie })).data?.csrfToken;
    if (csrf) await request("/api/v1/auth/logout", {method:"POST",cookie,csrf});
  }
}
