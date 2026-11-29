// Read-only ticket checks plus synthetic logins. Never print cookies or payloads.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { connect } from "../../services/tickets/node_modules/@nats-io/transport-node/lib/mod.js";
import { jetstreamManager } from "../../services/tickets/node_modules/@nats-io/jetstream/lib/mod.js";

const [phase, evidence] = process.argv.slice(2);
assert.ok(["before", "after"].includes(phase) && evidence);
const prefix = phase === "before" ? "fixit-recovery" : "fixit-restore";
const origin = phase === "before" ? "https://localhost:9443" : "https://localhost:10443";
const state = resolve(phase === "before" ? ".gate2-work/recovery/runtime" : ".gate2-work/restore/runtime");
assert.equal(process.env.NODE_EXTRA_CA_CERTS, join(state, "certs/ca.crt"));
const fixtures = JSON.parse(readFileSync(join(state, "accounts.json"), "utf8"));
const run = (...args) => execFileSync("podman", args, { encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "pipe"] }).trim();
const digest = value => createHash("sha256").update(Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest("hex");
async function request(path, cookie, body) {
  const r = await fetch(origin + path, { redirect: "error", signal: AbortSignal.timeout(12000),
    method: body ? "POST" : "GET", headers: { Origin: origin, ...(cookie ? { Cookie: cookie } : {}), ...(body ? {"Content-Type":"application/json"} : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}) });
  const data = r.headers.get("content-type")?.includes("application/json") ? (await r.json()).data : Buffer.from(await r.arrayBuffer());
  return { status: r.status, data, cookie: r.headers.get("set-cookie")?.split(";")[0] };
}
async function get(path, cookie) {
  const r = await request(path, cookie);
  assert.equal(r.status, 200, path);
  return r.data;
}
async function login(key) {
  assert.equal(fixtures[key].email, key + "@example.test");
  const r = await request("/api/v1/auth/login", null, fixtures[key]);
  assert.equal(r.status, 200);
  assert.ok(r.cookie);
  return r.cookie;
}
async function broker() {
  const port = run("port", prefix + "-nats", "4222/tcp").split(":").at(-1);
  const token = readFileSync(join(state,"chat.env"),"utf8").match(/^CHAT_NATS_TOKEN=(.+)$/m)?.[1];
  const nc = await connect({ servers: "tls://localhost:" + port, token, tls: {}, timeout: 5000, reconnect: false });
  try {
    const manager = await jetstreamManager(nc);
    const stream = await manager.streams.info("FIXIT_TICKET_EVENTS");
    const consumer = await manager.consumers.info("FIXIT_TICKET_EVENTS","chat-ticket-projection-v1");
    return { messages: stream.state.messages, lastSeq: stream.state.last_seq, ack: consumer.ack_floor.stream_seq };
  } finally { await nc.close(); }
}
const saved = phase === "after" ? JSON.parse(readFileSync(evidence,"utf8")) : null;
const cookie = saved?.cookie ?? await login("reporter");
await get("/api/v1/auth/me", cookie);
const list = await get("/api/v1/tickets?scope=mine", cookie);
const ticket = saved ? list.items.find(t => t.id === saved.ticketId) : list.items.find(t => t.status === "CLOSED");
assert.ok(ticket);
const path = "/api/v1/tickets/" + ticket.id;
const detail = await get(path, cookie);
const history = await get(path + "/messages", cookie);
const timeline = await get(path + "/events", cookie);
assert.ok(detail.attachments.length);
const file = await get(path + "/attachments/" + detail.attachments[0].id, cookie);
assert.ok(Buffer.isBuffer(file) && file.length);
const stateHash = { ticket: digest(detail), messages: digest(history), timeline: digest(timeline), attachment: digest(file), broker: await broker() };
assert.ok(stateHash.broker.messages >= 6);
assert.equal(run("exec",prefix+"-postgres","psql","-X","-U","postgres","-Atc","SELECT count(*) FROM tickets.outbox WHERE published_at IS NULL"),"0");
if (phase === "before") {
  writeFileSync(evidence, JSON.stringify({cookie, ticketId: ticket.id, stateHash}), {mode:0o600, flag:"wx"});
  console.log("PASS baseline: session, closed ticket, messages, timeline, attachment, broker and drained outbox");
} else {
  assert.equal(digest(stateHash),digest(saved.stateHash),"restored state differs");
  const fresh = await login("reporter");
  assert.equal(digest(await get(path,fresh)),stateHash.ticket);
  const other = await login("other");
  assert.ok([403,404].includes((await request(path,other)).status));
  console.log("PASS restore: exact state hashes and durable sequence; previous session, fresh login, other-reporter denial and outbox 0");
}
