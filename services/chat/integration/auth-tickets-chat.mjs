import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { io } from "socket.io-client";
import { startChat } from "../src/server.ts";

const {
  FIXIT_AUTH_ROOT: authRoot,
  FIXIT_TICKETS_ROOT: ticketsRoot,
  FIXIT_TEST_DB_URL: authDb,
  FIXIT_TEST_TICKETS_DB_URL: ticketsDb,
  FIXIT_TEST_MONGO_URL: mongoUri,
} = process.env;
assert(authRoot && ticketsRoot && authDb && ticketsDb && mongoUri);
const load = (root, path) => import(pathToFileURL(resolve(root, path)).href);
const { createAuthApp } = await load(authRoot, "services/auth/src/app.ts");
const { openAuthDatabase } = await load(authRoot, "services/auth/src/db.ts");
const { createApp } = await load(ticketsRoot, "dist/app.js");
const { openTicketsDatabase } = await load(ticketsRoot, "dist/database.js");
const argon2 = createRequire(resolve(authRoot, "package.json"))("argon2");
const origin = "https://fixit.integration.invalid";
const chatToken = randomBytes(32).toString("base64url");
const ticketToken = randomBytes(32).toString("base64url");
const db = openAuthDatabase(authDb);
const pool = openTicketsDatabase(ticketsDb);
const sockets = [];
let auth, tickets, chat;
const listen = async (app) => {
  const server = createServer(app);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, url: `http://127.0.0.1:${server.address().port}` };
};
const close = ({ server }) =>
  new Promise((done) => {
    server.close(done);
    server.closeAllConnections();
  });
const call = async (base, path, actor, method = "GET", body, status = 200) => {
  const response = await fetch(base + path, {
    method,
    headers: {
      origin,
      ...(actor ? { cookie: actor.cookie, "x-csrf-token": actor.csrf } : {}),
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(6500),
  });
  assert.equal(response.status, status, `${method} ${path}`);
  return status === 204 ? undefined : (await response.json()).data;
};
const socketFor = async (actor) => {
  const socket = io(chat.url, {
    transports: ["websocket"],
    extraHeaders: { Origin: origin, Cookie: actor.cookie },
    reconnection: false,
    timeout: 3000,
    autoConnect: false,
  });
  sockets.push(socket);
  await new Promise((done, reject) => {
    socket.once("connect", done);
    socket.once("connect_error", reject);
    socket.connect();
  });
  return socket;
};
const ack = (socket, event, payload) =>
  socket.timeout(5000).emitWithAck(event, payload);
const denied = (result, code) => {
  assert.equal(result.ok, false);
  assert.equal(result.error.code, code);
};
const received = (socket) =>
  new Promise((done, reject) => {
    const timer = setTimeout(() => {
      socket.off("chat:message", handler);
      reject(new Error("Missing broadcast"));
    }, 5000);
    function handler(message) {
      clearTimeout(timer);
      done(message);
    }
    socket.once("chat:message", handler);
  });
const expectNoBroadcast = (socket, timeoutMs = 1000) =>
  new Promise((resolve, reject) => {
    const handler = () => {
      clearTimeout(timer);
      reject(new Error("Revoked recipient received a broadcast"));
    };
    const timer = setTimeout(() => {
      socket.off("chat:message", handler);
      resolve();
    }, timeoutMs);
    socket.once("chat:message", handler);
  });
try {
  await db.$connect();
  const password = randomBytes(32).toString("base64url");
  const passwordHash = await argon2.hash(password, {
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });
  async function seed(role) {
    const email = `${randomUUID()}@invalid.example`;
    return db.user.create({
      data: {
        email,
        role,
        displayName: "Synthetic",
        accountStatus: "ACTIVE",
        passwordHash,
      },
    });
  }
  const [reporter, outsider, oldAgent, newAgent, admin] = await Promise.all([
    seed("REPORTER"),
    seed("REPORTER"),
    seed("SUPPORT_AGENT"),
    seed("SUPPORT_AGENT"),
    seed("ADMIN"),
  ]);
  auth = await listen(
    createAuthApp({
      database: db,
      publicOrigin: origin,
      csrfKey: randomUUID(),
      serviceTokens: [ticketToken, chatToken],
    }),
  );
  tickets = await listen(
    createApp(() => false, {
      database: pool,
      authUrl: auth.url,
      serviceToken: ticketToken,
      publicOrigin: origin,
      chatServiceToken: chatToken,
    }),
  );
  chat = await startChat({
    mongoUri,
    authUrl: auth.url,
    ticketsUrl: tickets.url,
    serviceToken: chatToken,
    origin,
    port: 0,
  });
  async function login(user) {
    const res = await fetch(`${auth.url}/api/v1/auth/login`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ email: user.email, password }),
      signal: AbortSignal.timeout(6500),
    });
    assert.equal(res.status, 200);
    const cookie = res.headers.get("set-cookie").split(";")[0];
    return {
      cookie,
      csrf: (await call(auth.url, "/api/v1/auth/csrf", { cookie })).csrfToken,
    };
  }
  const owner = await login(reporter);
  const other = await login(outsider);
  const previous = await login(oldAgent);
  const next = await login(newAgent);
  const operator = await login(admin);
  const created = await call(
    tickets.url,
    "/api/v1/tickets",
    owner,
    "POST",
    {
      title: "Integration ticket",
      description: "Synthetic IT issue",
      category: "NETWORK",
      reporterUrgency: "NORMAL",
    },
    201,
  );
  const ticketId = created.id;
  const path = `/api/v1/tickets/${ticketId}`;
  const join = { ticketId };
  const history = (actor, status = 200) =>
    call(chat.url, `${path}/messages`, actor, "GET", undefined, status);
  const ownerSocket = await socketFor(owner);
  const previousSocket = await socketFor(previous);
  const otherSocket = await socketFor(other);
  const nextSocket = await socketFor(next);
  assert.deepEqual(await history(owner), { items: [], nextCursor: null });
  denied(await ack(ownerSocket, "ticket:join", join), "CONFLICT");
  denied(await ack(otherSocket, "ticket:join", join), "NOT_FOUND");
  await history(other, 404);
  const claimed = await call(tickets.url, `${path}/claim`, previous, "POST");
  assert.equal(claimed.version, 2);
  for (const s of [ownerSocket, previousSocket])
    assert.equal((await ack(s, "ticket:join", join)).ok, true);
  denied(await ack(nextSocket, "ticket:join", join), "NOT_FOUND");
  const message = {
    ticketId,
    clientMessageId: randomUUID(),
    body: "Synthetic diagnostic",
  };
  const pending = received(previousSocket);
  const sent = await ack(ownerSocket, "chat:send", message);
  assert.equal(sent.ok, true);
  assert.equal((await pending).id, sent.data.messageId);
  assert.deepEqual(await ack(ownerSocket, "chat:send", message), sent);
  assert.equal((await history(owner)).items.length, 1);
  const reassigned = await call(
    tickets.url,
    `${path}/assignee`,
    operator,
    "PATCH",
    {
      assigneeId: newAgent.id,
      expectedVersion: claimed.version,
      reason: "Integration reassignment",
    },
  );
  await history(previous, 404);
  denied(await ack(previousSocket, "ticket:join", join), "NOT_FOUND");
  denied(
    await ack(previousSocket, "chat:send", {
      ...message,
      clientMessageId: randomUUID(),
    }),
    "NOT_FOUND",
  );
  assert.equal((await ack(nextSocket, "ticket:join", join)).ok, true);
  assert.equal((await history(next)).items[0].id, sent.data.messageId);
  const noStaleBroadcast = expectNoBroadcast(previousSocket);
  const delivered = received(nextSocket);
  const second = await ack(ownerSocket, "chat:send", {
    ...message,
    clientMessageId: randomUUID(),
  });
  assert.equal(second.ok, true);
  assert.equal((await delivered).id, second.data.messageId);
  await noStaleBroadcast;
  const prioritized = await call(
    tickets.url,
    `${path}/priority`,
    next,
    "PATCH",
    { priority: "P3_NORMAL", expectedVersion: reassigned.version },
  );
  const working = await call(tickets.url, `${path}/status`, next, "PATCH", {
    to: "IN_PROGRESS",
    expectedVersion: prioritized.version,
  });
  const resolved = await call(tickets.url, `${path}/status`, next, "PATCH", {
    to: "RESOLVED",
    expectedVersion: working.version,
  });
  await call(tickets.url, `${path}/status`, owner, "PATCH", {
    to: "CLOSED",
    expectedVersion: resolved.version,
  });
  denied(
    await ack(ownerSocket, "chat:send", {
      ...message,
      clientMessageId: randomUUID(),
    }),
    "CONFLICT",
  );
  assert.equal((await history(owner)).items.length, 2);
  await call(auth.url, "/api/v1/auth/logout", owner, "POST", undefined, 204);
  await history(owner, 401);
  denied(await ack(ownerSocket, "ticket:join", join), "UNAUTHORIZED");
  await close(tickets);
  tickets = undefined;
  await history(next, 503);
  denied(await ack(nextSocket, "ticket:join", join), "DEPENDENCY_UNAVAILABLE");
  console.log(
    "PASS: real Auth + Tickets + Chat; create, claim, live messages, deduplication, reassignment, isolation, close, logout and dependency failure.",
  );
} finally {
  for (const socket of sockets) socket.disconnect();
  if (chat) await chat.close();
  if (tickets) await close(tickets);
  if (auth) await close(auth);
  await pool.end();
  await db.$disconnect();
}
