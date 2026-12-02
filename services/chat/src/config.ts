import { z } from "zod";

const schema = z.object({
  MONGO_URI: z.string().min(1).optional(),
  MONGO_HOST: z
    .string()
    .regex(/^[a-zA-Z0-9.-]+$/)
    .optional(),
  MONGO_PORT: z.coerce.number().int().min(1).max(65535).default(27017),
  MONGO_DATABASE: z
    .string()
    .regex(/^[a-zA-Z0-9_-]+$/)
    .optional(),
  MONGO_USERNAME: z.string().min(1).optional(),
  MONGO_PASSWORD: z.string().min(1).optional(),
  MONGO_TLS_CA_PEM: z.string().min(1).optional(),
  AUTH_URL: z.url(),
  TICKETS_URL: z.url(),
  CHAT_SERVICE_TOKEN: z.string().min(16),
  PUBLIC_ORIGIN: z.url(),
  NODE_ENV: z.string().optional(),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  CHAT_SEND_LIMIT: z.coerce.number().int().positive().default(30),
  CHAT_READ_LIMIT: z.coerce.number().int().positive().default(120),
  INTERNAL_TIMEOUT_MS: z.coerce.number().int().positive().default(3000),
  CHAT_NATS_URL: z
    .string()
    .regex(/^tls:\/\//)
    .optional(),
  CHAT_NATS_TOKEN: z.string().min(16).optional(),
  CHAT_NATS_USER: z.literal("chat").optional(),
  CHAT_NATS_CA_PEM: z
    .string()
    .includes("-----BEGIN CERTIFICATE-----")
    .optional(),
});

function validMongoUri(value: string, production: boolean): boolean {
  let uri: URL;
  try {
    uri = new URL(value);
  } catch {
    return false;
  }
  if (!["mongodb:", "mongodb+srv:"].includes(uri.protocol) || !uri.hostname)
    return false;
  const entries = [...uri.searchParams.entries()].map(
    ([key, item]) => [key.toLowerCase(), item.toLowerCase()] as const,
  );
  const keys = entries.map(([key]) => key);
  if (new Set(keys).size !== keys.length) return false;
  const flags = new Map(entries);
  for (const key of [
    "tlsinsecure",
    "tlsallowinvalidcertificates",
    "tlsallowinvalidhostnames",
    "sslvalidate",
  ]) {
    if (flags.has(key)) return false;
  }
  if (
    production &&
    (flags.get("tls") === "false" || flags.get("ssl") === "false")
  ) {
    return false;
  }
  if (uri.protocol === "mongodb+srv:") return true;
  const tls = flags.get("tls") ?? flags.get("ssl");
  return !production || tls === "true";
}

export function loadChatConfig(env: NodeJS.ProcessEnv = process.env) {
  const result = schema.safeParse(env);
  if (!result.success) throw new Error("Invalid Chat configuration");
  const value = result.data;
  const production = value.NODE_ENV === "production";
  const parsedOrigin = new URL(value.PUBLIC_ORIGIN);
  const hasPrivateNatsSettings =
    Boolean(value.CHAT_NATS_USER || value.CHAT_NATS_CA_PEM) ||
    value.CHAT_NATS_URL === "tls://nats.fixit.internal:4222";
  const mongoParts = [
    value.MONGO_HOST,
    value.MONGO_DATABASE,
    value.MONGO_USERNAME,
    value.MONGO_PASSWORD,
  ];
  const hasMongoParts = mongoParts.every((part) => part !== undefined);
  const hasPartialMongoParts = mongoParts.some((part) => part !== undefined);
  let mongoUri = value.MONGO_URI;
  if (hasMongoParts) {
    if (mongoUri) throw new Error("Invalid Chat configuration");
    const databasePath = encodeURIComponent(value.MONGO_DATABASE ?? "");
    const connectionUrl = `mongodb://${value.MONGO_HOST}:${value.MONGO_PORT}/${databasePath}`;
    const uri = new URL(connectionUrl);
    uri.username = value.MONGO_USERNAME ?? "";
    uri.password = value.MONGO_PASSWORD ?? "";
    uri.searchParams.set("authSource", value.MONGO_DATABASE ?? "");
    uri.searchParams.set("tls", "true");
    mongoUri = uri.toString();
  }
  const hasValidCa = Boolean(
    value.MONGO_TLS_CA_PEM &&
      /-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----/.test(
        value.MONGO_TLS_CA_PEM,
      ),
  );
  if (
    parsedOrigin.origin !== value.PUBLIC_ORIGIN ||
    (production && parsedOrigin.protocol !== "https:") ||
    (hasPartialMongoParts && !hasMongoParts) ||
    !mongoUri ||
    !validMongoUri(mongoUri, production) ||
    (production && !hasValidCa) ||
    (value.MONGO_TLS_CA_PEM !== undefined && !hasValidCa) ||
    Boolean(value.CHAT_NATS_URL) !== Boolean(value.CHAT_NATS_TOKEN) ||
    (hasPrivateNatsSettings &&
      !(
        value.CHAT_NATS_URL &&
        value.CHAT_NATS_TOKEN &&
        value.CHAT_NATS_USER &&
        value.CHAT_NATS_CA_PEM
      ))
  ) {
    throw new Error("Invalid Chat configuration");
  }
  return { ...value, MONGO_URI: mongoUri };
}
