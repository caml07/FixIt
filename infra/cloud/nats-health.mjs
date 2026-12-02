import { access } from "node:fs/promises";

try {
  await access("/run/fixit-nats/ready");
  const response = await fetch("http://127.0.0.1:8222/healthz?js-enabled-only=true", {
    signal: AbortSignal.timeout(2000),
  });
  if (!response.ok) process.exitCode = 1;
} catch {
  process.exitCode = 1;
}
