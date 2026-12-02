import { loadChatConfig } from "./config.js";
import { materializeMongoCa } from "./mongo-ca.js";
import { startChat } from "./server.js";

let value: ReturnType<typeof loadChatConfig>;
try {
  value = loadChatConfig();
} catch {
  process.stderr.write("Chat: configuracion invalida\n");
  process.exit(1);
}
let mongoCa: Awaited<ReturnType<typeof materializeMongoCa>> | undefined;
try {
  mongoCa = value.MONGO_TLS_CA_PEM
    ? await materializeMongoCa(value.MONGO_TLS_CA_PEM)
    : undefined;
  let closing: Promise<void> | undefined;
  const chat = await startChat({
    mongoUri: value.MONGO_URI,
    ...(mongoCa ? { mongoTlsCAFile: mongoCa.path } : {}),
    authUrl: value.AUTH_URL,
    ticketsUrl: value.TICKETS_URL,
    serviceToken: value.CHAT_SERVICE_TOKEN,
    origin: new URL(value.PUBLIC_ORIGIN).origin,
    port: value.PORT,
    host: "0.0.0.0",
    sendLimit: value.CHAT_SEND_LIMIT,
    readLimit: value.CHAT_READ_LIMIT,
    timeoutMs: value.INTERNAL_TIMEOUT_MS,
    broker:
      value.CHAT_NATS_URL && value.CHAT_NATS_TOKEN
        ? {
            endpoint: value.CHAT_NATS_URL,
            token: value.CHAT_NATS_TOKEN,
            tls: true,
            ...(value.CHAT_NATS_USER && value.CHAT_NATS_CA_PEM
              ? {
                  privateAuth: {
                    user: value.CHAT_NATS_USER,
                    pass: value.CHAT_NATS_TOKEN,
                    ca: value.CHAT_NATS_CA_PEM,
                  },
                }
              : {}),
          }
        : undefined,
  });
  process.stdout.write(
    `${JSON.stringify({ event: "chat.started", port: value.PORT })}\n`,
  );
  const shutdown = () => {
    closing ??= (async () => {
      try {
        await chat.close();
      } finally {
        await mongoCa?.cleanup();
      }
    })();
    return closing;
  };
  for (const signal of ["SIGTERM", "SIGINT"])
    process.once(signal, () => {
      void shutdown().catch(() => {
        process.exitCode = 1;
      });
    });
} catch {
  // CA material is owned by this process and must be removed if startup fails.
  if (mongoCa) await mongoCa.cleanup().catch(() => undefined);
  process.stderr.write(
    "Chat: fallo de arranque, comprobar configuracion y dependencias\n",
  );
  process.exitCode = 1;
}
