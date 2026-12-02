import { spawn } from "node:child_process";
import { randomBytes, X509Certificate } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { connect } from "@nats-io/transport-node";

const state = "/run/fixit-nats";
const stream = "FIXIT_TICKET_EVENTS";
const durable = "chat-ticket-projection-v1";
const subject = "fixit.ticket.*.v1";
const dns = "nats.fixit.internal";
const stop = new AbortController();
let server;

function takeSecret(name) {
  const value = process.env[name];
  delete process.env[name];
  if (!value) throw new Error("Missing NATS secret");
  return value;
}

async function put(name, value) {
  await writeFile(`${state}/${name}`, value, { mode: 0o600 });
}

async function provision(ca, pass) {
  let connection;
  for (let i = 0; i < 20 && !connection; i++) {
    stop.signal.throwIfAborted();
    try {
      connection = await connect({
        servers: "tls://127.0.0.1:4222",
        user: "bootstrap",
        pass,
        inboxPrefix: "_INBOX.bootstrap",
        tls: { ca, servername: dns, handshakeFirst: true },
        timeout: 1000,
        reconnect: false,
      });
    } catch {
      await delay(250, undefined, { signal: stop.signal });
    }
  }
  if (!connection) throw new Error("NATS startup timeout");
  try {
    async function request(api, config) {
      const reply = await connection.request(
        `$JS.API.${api}`,
        JSON.stringify(config),
        { timeout: 2000 },
      );
      if (reply.json().error) throw new Error("JetStream provisioning rejected");
    }
    await request(`STREAM.CREATE.${stream}`, {
      name: stream,
      subjects: [subject],
      storage: "file",
      retention: "limits",
      num_replicas: 1,
      max_bytes: 32 * 1024 * 1024,
      max_age: 3600 * 1e9,
      duplicate_window: 120 * 1e9,
    });
    await request(`CONSUMER.DURABLE.CREATE.${stream}.${durable}`, {
      stream_name: stream,
      config: {
        durable_name: durable,
        filter_subject: subject,
        deliver_policy: "all",
        ack_policy: "explicit",
        ack_wait: 60 * 1e9,
        max_deliver: 10,
        max_ack_pending: 1,
      },
    });
  } finally {
    await connection.close();
  }
}

try {
  const ca = takeSecret("NATS_TLS_CA_PEM");
  const cert = takeSecret("NATS_TLS_CERT_PEM");
  const key = takeSecret("NATS_TLS_KEY_PEM");
  const tickets = takeSecret("NATS_TICKETS_PASSWORD");
  const chat = takeSecret("NATS_CHAT_PASSWORD");
  const bootstrap = randomBytes(32).toString("hex");
  if (!/^[A-Za-z0-9]{48}$/.test(tickets) ||
      !/^[A-Za-z0-9]{48}$/.test(chat) || tickets === chat ||
      !new X509Certificate(cert).checkHost(dns, { subject: "never" })) {
    throw new Error("Invalid NATS credentials or certificate");
  }
  await rm(`${state}/ready`, { force: true });
  await put("server-cert.pem", cert);
  await put("server-key.pem", key);
  const template = await readFile("/app/nats.conf", "utf8");
  await put("nats.conf", template
    .replace("@TICKETS_PASSWORD@", tickets)
    .replace("@CHAT_PASSWORD@", chat)
    .replace("@BOOTSTRAP_PASSWORD@", bootstrap));
  server = spawn("/usr/local/bin/nats-server", ["-c", `${state}/nats.conf`], {
    env: {},
    stdio: "inherit",
  });
  const exited = new Promise((resolve) => {
    server.once("exit", (code) => { stop.abort(); resolve(code); });
    server.once("error", () => { stop.abort(); resolve(1); });
  });
  const shutdown = () => {
    stop.abort();
    server.kill("SIGTERM");
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  try {
    await provision(ca, bootstrap);
    stop.signal.throwIfAborted();
    await put("ready", "");
    console.info("NATS ticket stream and Chat consumer ready");
    process.exitCode = (await exited) ?? 1;
  } catch {
    shutdown();
    await exited;
    throw new Error("JetStream initialization failed");
  }
} catch {
  console.error("NATS startup failed. Check TLS material, credentials and broker configuration.");
  process.exitCode = 1;
}
