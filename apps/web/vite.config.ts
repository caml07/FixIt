import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const chatTarget = process.env.FIXIT_CHAT_TARGET ?? "https://localhost:8443";
const fixturesTarget = process.env.FIXIT_FIXTURES_TARGET ?? chatTarget;
const authTarget = process.env.FIXIT_AUTH_TARGET ?? chatTarget;
const ticketsTarget = process.env.FIXIT_TICKETS_TARGET ?? chatTarget;
const origin = process.env.FIXIT_PUBLIC_ORIGIN ?? "https://localhost:8443";
const proxy = (target: string) => ({
  target,
  changeOrigin: true,
  secure: false,
  headers: { origin },
});

export default defineConfig({
  plugins: [
    react(),
    {
      name: "fixit-service-worker",
      apply: "build",
      generateBundle(_options, bundle) {
        const hash = createHash("sha256");
        for (const [name, output] of Object.entries(bundle).sort(([a], [b]) =>
          a.localeCompare(b),
        )) {
          hash
            .update(name)
            .update(output.type === "chunk" ? output.code : output.source);
        }
        for (const file of [
          "offline.html",
          "manifest.webmanifest",
          "icons/icon-192.png",
          "icons/icon-512.png",
          "icons/icon-maskable-512.png",
          "icons/apple-touch-icon.png",
        ]) {
          hash.update(readFileSync(new URL(`./public/${file}`, import.meta.url)));
        }
        const buildId = hash.digest("hex").slice(0, 12);
        const template = readFileSync(
          new URL("./scripts/pwa-sw.js", import.meta.url),
          "utf8",
        );
        this.emitFile({
          type: "asset",
          fileName: "sw.js",
          source: template.replace("__BUILD_ID__", buildId),
        });
      },
    },
  ],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api/v1/auth": proxy(authTarget),
      "/api/v1/admin": proxy(authTarget),
      "^/api/v1/tickets/[^/]+/messages(?:\\?|$)": proxy(chatTarget),
      "/api/v1/tickets": proxy(ticketsTarget),
      "/api/v1/categories": proxy(ticketsTarget),
      "/api/v1": proxy(chatTarget),
      "/__dev": proxy(fixturesTarget),
      "/socket.io": { ...proxy(chatTarget), ws: true },
    },
  },
  preview: { host: "127.0.0.1", port: 4173, strictPort: true },
});
