import assert from "node:assert/strict";
import { test } from "node:test";
import { loadChatConfig } from "../src/config.js";

const base = {
  MONGO_URI: "mongodb://127.0.0.1:27017/fixit",
  AUTH_URL: "http://auth:3001",
  TICKETS_URL: "http://tickets:3002",
  CHAT_SERVICE_TOKEN: "synthetic-local-token-long-enough",
  PUBLIC_ORIGIN: "http://localhost:8080",
  NODE_ENV: "test",
};
const syntheticCa = [
  "-----BEGIN CERTIFICATE-----",
  "synthetic",
  "-----END CERTIFICATE-----",
].join("\n");

test("the private JetStream endpoint requires the Chat identity, password and CA", () => {
  const broker = {
    ...base,
    CHAT_NATS_URL: "tls://nats.fixit.internal:4222",
    CHAT_NATS_USER: "chat",
    CHAT_NATS_TOKEN: "synthetic-broker-password",
    CHAT_NATS_CA_PEM: syntheticCa,
  };
  assert.equal(loadChatConfig(broker).CHAT_NATS_CA_PEM, syntheticCa);
  assert.throws(() => loadChatConfig({ ...broker, CHAT_NATS_USER: "tickets" }));
  assert.throws(() =>
    loadChatConfig({ ...broker, CHAT_NATS_CA_PEM: undefined }),
  );
  assert.throws(() =>
    loadChatConfig({ ...broker, CHAT_NATS_TOKEN: undefined }),
  );
});

test("Chat accepts local MongoDB and Atlas SRV configuration", () => {
  assert.equal(loadChatConfig(base).MONGO_URI, base.MONGO_URI);
  assert.equal(
    loadChatConfig({
      ...base,
      NODE_ENV: "production",
      MONGO_URI: "mongodb+srv://chat.example.invalid/fixit",
      PUBLIC_ORIGIN: "https://fixit.example.invalid",
      MONGO_TLS_CA_PEM: syntheticCa,
    }).MONGO_URI,
    "mongodb+srv://chat.example.invalid/fixit",
  );
});

test("production builds a TLS Mongo URI from secret credentials and private host settings", () => {
  const config = loadChatConfig({
    ...base,
    MONGO_URI: undefined,
    MONGO_HOST: "mongo.fixit.internal",
    MONGO_PORT: "27017",
    MONGO_DATABASE: "fixit_chat",
    MONGO_USERNAME: "chat@app",
    MONGO_PASSWORD: "secret:/@?#",
    MONGO_TLS_CA_PEM: syntheticCa,
    NODE_ENV: "production",
    PUBLIC_ORIGIN: "https://fixit.example.invalid",
  });
  const uri = new URL(config.MONGO_URI);
  assert.equal(uri.hostname, "mongo.fixit.internal");
  assert.equal(uri.port, "27017");
  assert.equal(uri.pathname, "/fixit_chat");
  assert.equal(decodeURIComponent(uri.username), "chat@app");
  assert.equal(decodeURIComponent(uri.password), "secret:/@?#");
  assert.equal(uri.searchParams.get("authSource"), "fixit_chat");
  assert.equal(uri.searchParams.get("tls"), "true");
});

test("production Mongo credentials require a CA and complete connection settings", () => {
  const production = {
    ...base,
    MONGO_URI: undefined,
    MONGO_HOST: "mongo.fixit.internal",
    MONGO_DATABASE: "fixit_chat",
    MONGO_USERNAME: "fixit_chat_app",
    MONGO_PASSWORD: "synthetic-password",
    NODE_ENV: "production",
    PUBLIC_ORIGIN: "https://fixit.example.invalid",
  };
  assert.throws(() => loadChatConfig(production));
  assert.throws(() =>
    loadChatConfig({ ...production, MONGO_TLS_CA_PEM: "not a certificate" }),
  );
  assert.throws(() =>
    loadChatConfig({
      ...production,
      MONGO_TLS_CA_PEM: syntheticCa,
      MONGO_PASSWORD: undefined,
    }),
  );
});

test("production requires TLS for non-SRV MongoDB and rejects TLS bypass flags", () => {
  const production = {
    ...base,
    NODE_ENV: "production",
    PUBLIC_ORIGIN: "https://fixit.example.invalid",
  };
  assert.throws(() => loadChatConfig(production));
  assert.throws(() =>
    loadChatConfig({
      ...production,
      MONGO_URI: "mongodb://db.example.invalid/fixit?tls=true&tlsInsecure=true",
    }),
  );
  assert.throws(() =>
    loadChatConfig({
      ...production,
      MONGO_URI: "mongodb://db.example.invalid/fixit?tls=false",
    }),
  );
  assert.throws(() =>
    loadChatConfig({
      ...production,
      MONGO_URI: "mongodb://db.example.invalid/fixit?tls=false&tls=true",
    }),
  );
  assert.throws(() =>
    loadChatConfig({
      ...production,
      MONGO_URI: "mongodb+srv://db.example.invalid/fixit?tls=false",
    }),
  );
  assert.throws(() =>
    loadChatConfig({
      ...production,
      MONGO_URI: "mongodb+srv://db.example.invalid/fixit?ssl=false",
    }),
  );
});

test("production requires an HTTPS origin and a canonical origin without path", () => {
  assert.throws(() =>
    loadChatConfig({
      ...base,
      NODE_ENV: "production",
      PUBLIC_ORIGIN: "http://fixit.example.invalid",
      MONGO_URI: "mongodb+srv://chat.example.invalid/fixit",
    }),
  );
  assert.throws(() =>
    loadChatConfig({
      ...base,
      PUBLIC_ORIGIN: "http://localhost:8080/path",
    }),
  );
});
