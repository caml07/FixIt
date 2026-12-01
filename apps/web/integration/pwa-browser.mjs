import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { chromium } from "playwright";

const server = spawn(
  process.execPath,
  ["node_modules/vite/bin/vite.js", "preview", "--port", "4178", "--strictPort"],
  { stdio: "ignore" },
);
let browser;
let proxy;
try {
  const upstream = "http://127.0.0.1:4178";
  for (let attempt = 0; ; attempt++) {
    try {
      await fetch(upstream);
      break;
    } catch (error) {
      if (attempt >= 40 || server.exitCode !== null) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  let updated = false;
  proxy = createServer(async (request, response) => {
    try {
      const result = await fetch(new URL(request.url, upstream));
      response.statusCode = result.status;
      response.setHeader(
        "content-type",
        result.headers.get("content-type") ?? "application/octet-stream",
      );
      response.setHeader("cache-control", "no-store");
      if (request.url === "/sw.js") {
        const source = await result.text();
        response.end(updated ? `${source}\n// Second test version\n` : source);
      } else {
        response.end(Buffer.from(await result.arrayBuffer()));
      }
    } catch {
      response.writeHead(502).end();
    }
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${proxy.address().port}`;
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.FIXIT_CHROMIUM_PATH,
  });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(origin);
  await page.getByText("Install FixIt").waitFor();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.evaluate(() => fetch("/api/v1/tickets").catch(() => null));
  const cached = await page.evaluate(async () => {
    const names = await caches.keys();
    return (
      await Promise.all(
        names.map(async (name) =>
          (
            await (await caches.open(name)).keys()
          ).map((request) => new URL(request.url).pathname),
        ),
      )
    ).flat();
  });
  assert(cached.includes("/offline.html"));
  assert(!cached.some((path) => path.startsWith("/api/")));
  updated = true;
  await page.evaluate(async () => (await navigator.serviceWorker.ready).update());
  await page.getByText("An update is ready.", { exact: false }).waitFor();
  const oldWorker = await page.evaluate(
    () => navigator.serviceWorker.controller.scriptURL,
  );
  assert(oldWorker.endsWith("/sw.js"));
  await Promise.all([
    page.waitForEvent("load"),
    page.getByRole("button", { name: "Update now" }).click(),
  ]);
  await page.getByText("Install FixIt").waitFor();
  assert.equal(await page.getByRole("button", { name: "Update now" }).count(), 0);
  await context.setOffline(true);
  await page.reload();
  await page.getByRole("heading", { name: "You’re offline" }).waitFor();
  console.log(
    "PASS: registration, update confirmation, offline fallback and no API responses in Cache Storage",
  );
} finally {
  await browser?.close();
  if (proxy) await new Promise((resolve) => proxy.close(resolve));
  server.kill();
}
