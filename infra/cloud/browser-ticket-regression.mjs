// Explicitly authorized, synthetic, two-browser Cloud smoke. Local bundle
// interception exercises a candidate against the real API without deploying it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "../../apps/web/node_modules/playwright/index.mjs";

assert.equal(process.env.FIXIT_CLOUD_BROWSER_TEST, "1", "Explicit Cloud test authorization required");
const origin = new URL(readFileSync(process.env.FIXIT_PUBLIC_ORIGIN_FILE, "utf8").trim());
assert.equal(origin.protocol, "https:");
assert.match(origin.hostname, /^[a-z0-9-]+\.trycloudflare\.com$/);
assert.equal(origin.href, origin.origin + "/");
const accounts = JSON.parse(readFileSync(process.env.FIXIT_TEST_ACCOUNTS_FILE, "utf8"));
for (const key of ["reporter", "agent"]) {
  assert.match(accounts[key].email, /^[^@]+@example\.test$/);
  assert.equal(typeof accounts[key].password, "string");
}
const dist = resolve(dirname(fileURLToPath(import.meta.url)), "../../apps/web/dist");
const localBundle = process.env.FIXIT_CLOUD_USE_LOCAL_BUNDLE === "1";
const browser = await chromium.launch({ headless: true, executablePath: process.env.FIXIT_CHROMIUM_PATH });
const heading = (page, name) => page.getByRole("heading", { name, exact: true }).waitFor({ timeout: 20000 });
const live = page => page.getByText("Live", { exact: true }).waitFor({ timeout: 25000 });
const action = (page, name) => page.getByRole("button", { name, exact: true });
const title = `QA ${Date.now().toString(36)}`;
const errors = [];
let ticketPath;

async function login(key, workspace) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: "block" });
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin.origin);
  await heading(page, "Welcome back");
  await page.getByLabel("Work email").fill(accounts[key].email);
  await page.getByLabel("Password", { exact: true }).fill(accounts[key].password);
  await action(page, "Sign in").click();
  await heading(page, workspace);
  return { page, context };
}

async function candidate(context) {
  const mime = { ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".png": "image/png" };
  await context.route(`${origin.origin}/**`, async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.isNavigationRequest() && !path.startsWith("/api/")) {
      await route.fulfill({ path: resolve(dist, "index.html"), contentType: "text/html" });
      return;
    }
    if (/^\/assets\/[a-zA-Z0-9_.-]+$/.test(path)) {
      const file = resolve(dist, path.slice(1));
      await route.fulfill({ path: file, contentType: mime[extname(file)] ?? "application/octet-stream" });
      return;
    }
    await route.continue();
  });
}

async function read(page, path) {
  return page.evaluate(async path => {
    const response = await fetch(path, { credentials: "include" });
    return { status: response.status, data: (await response.json()).data };
  }, path);
}

try {
  const reporter = await login("reporter", "My requests");
  const agent = await login("agent", "Support inbox");
  console.log("PASS: two independent Cloud sessions authenticated");
  await reporter.page.goto(origin.origin + "/requests/new");
  await heading(reporter.page, "New request");
  await reporter.page.getByLabel("Subject").fill("prueba");
  await reporter.page.getByLabel("What happened?").fill("prueba");
  console.log("Deployed form blocks prueba/prueba:", await action(reporter.page, "Submit request").isDisabled());
  if (localBundle) {
    await Promise.all([candidate(reporter.context), candidate(agent.context)]);
    await Promise.all([reporter.page.reload(), agent.page.reload()]);
    await heading(reporter.page, "New request");
    await heading(agent.page, "Support inbox");
    console.log("Candidate frontend loaded in both browsers; API and WSS remain on AWS");
  }
  // Neither page is reloaded from this point through closing the ticket.
  await reporter.page.getByLabel("Subject").fill(title);
  await reporter.page.getByLabel("What happened?").fill("prueba");
  await action(reporter.page, "Submit request").click({ timeout: 10000 });
  await heading(reporter.page, title);
  ticketPath = new URL(reporter.page.url()).pathname;
  assert.match(ticketPath, /^\/tickets\/[0-9a-f-]{36}$/);
  const api = "/api/v1" + ticketPath;
  console.log("PASS: created short ticket", ticketPath.split("/").at(-1));
  const open = await read(reporter.page, api);
  assert.equal(open.status, 200);
  assert.equal(open.data.status, "OPEN");
  assert.equal(open.data.description, "prueba");
  await reporter.page.getByText("Conversation opens after assignment").waitFor();
  assert.equal(await reporter.page.getByRole("textbox", { name: "Write a message" }).count(), 0);
  const available = agent.page.getByRole("row").filter({ hasText: title });
  await available.waitFor({ timeout: 25000 });
  console.log("PASS: agent inbox receives new ticket without refresh");
  await action(available, "Claim").click();
  await heading(agent.page, title);
  await Promise.all([live(reporter.page), live(agent.page)]);
  const claimed = await read(agent.page, api);
  assert.equal(claimed.data.status, "ASSIGNED");
  assert.equal(claimed.data.effectivePriority, null);
  console.log("PASS: claim opens both chat rooms without priority or refresh");
  const first = `Synthetic reporter message ${title}`;
  const second = `Synthetic agent reply ${title}`;
  await reporter.page.getByRole("textbox", { name: "Write a message" }).fill(first);
  await action(reporter.page, "Send message").click();
  await agent.page.getByText(first, { exact: true }).waitFor({ timeout: 20000 });
  await agent.page.getByRole("textbox", { name: "Write a message" }).fill(second);
  await action(agent.page, "Send message").click();
  await reporter.page.getByText(second, { exact: true }).waitFor({ timeout: 20000 });
  const history = await read(reporter.page, api + "/messages");
  assert.equal(history.status, 200);
  assert.deepEqual(history.data.items.map(item => item.body), [first, second]);
  console.log("PASS: two-way chat before priority, both messages persisted exactly once");
  await agent.page.locator("#official-priority").selectOption("P3_NORMAL");
  await action(agent.page, "Save priority").click();
  await action(agent.page, "Start work").click({ timeout: 20000 });
  await action(agent.page, "Mark resolved").click({ timeout: 20000 });
  await action(reporter.page, "Confirm & close").click({ timeout: 25000 });
  await reporter.page.getByText("Closed", { exact: true }).first().waitFor({ timeout: 20000 });
  assert.equal((await read(reporter.page, api)).data.status, "CLOSED");
  assert.deepEqual(errors, []);
  console.log("PASS: priority, start work, resolve and close without refresh; no browser errors");
} finally {
  if (ticketPath) console.log("Synthetic audit ticket:", ticketPath);
  await browser.close();
}
