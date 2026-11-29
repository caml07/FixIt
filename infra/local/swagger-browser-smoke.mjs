import assert from "node:assert/strict";
import { createHash, X509Certificate } from "node:crypto";
import { readFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "../../apps/web/node_modules/playwright/index.mjs";

const origin = "https://localhost:8443";
const state = process.env.FIXIT_LOCAL_STATE;
assert.ok(state);
const cert = new X509Certificate(readFileSync(join(state, "certs/nginx.crt")));
const spki = createHash("sha256").update(cert.publicKey.export({ type: "spki", format: "der" })).digest("base64");
const browser = await chromium.launch({
  executablePath: process.env.FIXIT_CHROMIUM_PATH,
  headless: true,
  args: [`--ignore-certificate-errors-spki-list=${spki}`],
});
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const unexpected = [];
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", async route => {
    if (!route.request().url().startsWith(origin + "/api-docs")) {
      unexpected.push(route.request().url());
      await route.abort();
      return;
    }
    await route.continue();
  });
  await page.goto(origin + "/api-docs/");
  await page.locator(".swagger-ui .info .title").waitFor();
  assert.match(await page.locator(".swagger-ui .info .title").innerText(), /FixIt API/);
  assert.equal(await page.locator(".opblock").count(), 25);
  const operation = page.locator(".opblock").filter({ hasText: "/api/v1/auth/password/change" });
  await operation.locator(".opblock-summary").click();
  await operation.locator(".opblock-body").waitFor();
  assert.equal(await page.getByRole("button", { name: "Try it out" }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Execute", exact: true }).count(), 0);
  assert.equal(await page.getByText("/internal/v1/", { exact: false }).count(), 0);
  const result = await page.evaluate(async () => {
    const spec = await (await fetch("./openapi.json")).json();
    return { version: spec.info.version, paths: Object.keys(spec.paths), schemes: Object.keys(spec.components.securitySchemes) };
  });
  assert.equal(result.version, "0.6.0");
  assert.equal(result.paths.length, 22);
  assert.ok(result.paths.every(path => path === "/health" || path.startsWith("/api/v1/")));
  assert.deepEqual(result.schemes, ["sessionCookie"]);
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
  mkdirSync(join(state, "evidence"), { recursive: true });
  await page.screenshot({ path: join(state, "evidence", "swagger-api-reference.png"), animations: "disabled" });
  console.log("PASS: Swagger UI renders 22 public paths / 25 operations; read-only, local assets, no internal bearer or external requests.");
} finally {
  await browser.close();
}
