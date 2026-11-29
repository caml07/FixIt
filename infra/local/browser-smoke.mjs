import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, mkdirSync } from "node:fs";
import { createHash, X509Certificate } from "node:crypto";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "../../apps/web/node_modules/playwright/index.mjs";

const state = process.env.FIXIT_LOCAL_STATE;
if (!state) throw new Error("Set FIXIT_LOCAL_STATE to the local runtime directory");
const origin = "https://localhost:8443";
const accounts = JSON.parse(readFileSync(join(state, "accounts.json"), "utf8"));
const certificate = new X509Certificate(readFileSync(join(state, "certs/nginx.crt")));
const spki = createHash("sha256").update(certificate.publicKey.export({ type: "spki", format: "der" })).digest("base64");
const evidence = join(state, "evidence");
mkdirSync(evidence, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.FIXIT_CHROMIUM_PATH,
  headless: true,
  args: [`--ignore-certificate-errors-spki-list=${spki}`],
});
const errors = [];
const title = `Local integration test ${Date.now()}`;
const check = (page, name) => page.getByRole("heading", { name, exact: true }).waitFor({ timeout: 15000 });
async function login(key, heading, mobile = false) {
  const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 }, isMobile: mobile, hasTouch: mobile });
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin);
  await check(page, "Welcome back");
  await page.getByLabel("Work email").fill(accounts[key].email);
  await page.getByLabel("Password", { exact: true }).fill(accounts[key].password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await check(page, heading);
  const cookie = (await context.cookies()).find(c => c.name === "__Host-fixit_session");
  assert(cookie?.httpOnly && cookie.secure && cookie.path === "/");
  return { context, page };
}
async function request(page, path, method = "GET", payload, csrf) {
  return page.evaluate(async ({ path, method, payload, csrf }) => {
    const response = await fetch(path, {
      method, credentials: "include",
      headers: { ...(payload ? { "content-type": "application/json" } : {}), ...(csrf ? { "x-csrf-token": csrf } : {}) },
      body: payload ? JSON.stringify(payload) : undefined,
    });
    let body; try { body = await response.json(); } catch {}
    return { status: response.status, data: body?.data, error: body?.error };
  }, { path, method, payload, csrf });
}
async function screenshot(page, name) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(evidence, name), animations: "disabled" });
}
function chunk(type, data) {
  const result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length);
  result.write(type, 4);
  data.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
  return result;
}
const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"),
  chunk("IHDR", Buffer.from("00000001000000010802000000", "hex")),
  chunk("IDAT", deflateSync(Buffer.from([0, 123, 50, 0]))), chunk("IEND", Buffer.alloc(0))]);
try {
  const { page: reporter } = await login("reporter", "My requests", true);
  const { page: agent } = await login("agent", "Support inbox");
  const { page: other } = await login("other", "My requests");
  await reporter.goto(origin + "/requests/new");
  await check(reporter, "New request");
  await reporter.getByLabel("Subject").fill(title);
  await reporter.getByLabel("What happened?").fill("Synthetic network access issue from the browser integration test.");
  await reporter.locator('input[type="file"]').setInputFiles({ name: "evidence.png", mimeType: "image/png", buffer: png });
  await screenshot(reporter, "new-request-mobile.png");
  await reporter.getByRole("button", { name: "Submit request" }).click();
  await check(reporter, title);
  const ticketPath = new URL(reporter.url()).pathname;
  assert.match(ticketPath, /^\/tickets\/[0-9a-f-]{36}$/);
  const api = "/api/v1" + ticketPath;
  const record = await request(reporter, api);
  assert.equal(record.status, 200);
  assert.equal(record.data.attachments.length, 1);
  assert.equal(record.data.version, 2);
  assert.equal((await request(other, api)).status, 404);
  assert.equal((await request(other, api + "/messages")).status, 404);
  assert.equal((await request(reporter, "/internal/v1/sessions/introspect")).status, 404);
  await reporter.getByText("Conversation opens after assignment").waitFor();
  await agent.goto(origin + "/inbox");
  const available = agent.getByRole("row").filter({ hasText: title });
  await available.getByRole("button", { name: "Claim", exact: true }).click();
  await check(agent, title);
  await agent.getByText("Live", { exact: true }).waitFor({ timeout: 15000 });
  // Assignment must reach the still-open reporter page via JetStream and WSS.
  await reporter.getByText("Live", { exact: true }).waitFor({ timeout: 15000 });
  const first = "Synthetic reporter: network connection failed.";
  const reply = "Synthetic agent: checking the connection.";
  await reporter.getByRole("textbox", { name: "Write a message" }).fill(first);
  await reporter.getByRole("button", { name: "Send message" }).click();
  await agent.getByText(first, { exact: true }).waitFor();
  await agent.getByRole("textbox", { name: "Write a message" }).fill(reply);
  await agent.getByRole("button", { name: "Send message" }).click();
  await reporter.getByText(reply, { exact: true }).waitFor();
  await screenshot(agent, "agent-conversation-desktop.png");
  await screenshot(reporter, "reporter-conversation-mobile.png");
  await reporter.reload();
  await reporter.getByText(reply, { exact: true }).waitFor();
  const history = await request(reporter, api + "/messages");
  assert.equal(history.status, 200);
  assert.equal(history.data.items.length, 2);
  const events = await request(reporter, api + "/events");
  assert.equal(events.status, 200);
  assert.deepEqual(events.data.items.map(e => e.eventType), ["CREATED", "ATTACHMENT_ADDED", "CLAIMED"]);
  const noCsrf = await request(reporter, "/api/v1/tickets", "POST", { title: "Denied test", category: "NETWORK", description: "Synthetic CSRF negative test", reporterUrgency: "NORMAL" });
  assert.equal(noCsrf.status, 403);
  assert.equal(await reporter.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await agent.locator("#official-priority").selectOption("P2_HIGH");
  await agent.getByRole("button", { name: "Save priority" }).click();
  await agent.getByRole("button", { name: "Save priority" }).isDisabled();
  await agent.getByRole("button", { name: "Start work" }).click();
  await agent.getByRole("button", { name: "Mark resolved" }).click();
  await reporter.getByRole("button", { name: "Confirm & close" }).click();
  await reporter.getByText("Closed", { exact: true }).first().waitFor();
  assert.equal((await request(reporter, api)).data.status, "CLOSED");
  assert.equal((await request(reporter, api + "/messages")).data.items.length, 2);
  const ticketId = ticketPath.split("/").at(-1);
  const query = `SELECT event_type, published_at IS NOT NULL FROM tickets.outbox WHERE ticket_id='${ticketId}' ORDER BY aggregate_version`;
  const expected = ["ticket.created.v1|t", "ticket.claimed.v1|t", ...Array(3).fill("ticket.status-changed.v1|t")];
  let actual = [];
  for (let attempt = 0; attempt < 30; attempt++) {
    actual = execFileSync("podman", ["exec", "fixit-integration-postgres", "psql", "-X", "-U", "postgres", "-Atc", query], { encoding: "utf8" }).trim().split("\n");
    if (JSON.stringify(actual) === JSON.stringify(expected)) break;
    await delay(1000);
  }
  assert.deepEqual(actual, expected, "All ticket events must be acknowledged by JetStream");
  await screenshot(reporter, "closed-mobile.png");
  assert.deepEqual(errors, []);
  console.log("Verified ticket ID:", record.data.id);
  console.log("PASS: real browser login, evidence, claim, bidirectional live WSS, persisted history, timeline, CSRF/ownership denial, priority, resolve, close, JetStream publication");
} finally {
  await browser.close();
}
