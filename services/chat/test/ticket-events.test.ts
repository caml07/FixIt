import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  AckPolicy,
  jetstream,
  jetstreamManager,
  RetentionPolicy,
  StorageType,
} from "@nats-io/jetstream";
import { connect, type NatsConnection } from "@nats-io/transport-node";
import mongoose from "mongoose";
import { io } from "socket.io-client";
import {
  agentId,
  otherId,
  reporterId,
  startFixtures,
  ticketId,
} from "../local/fixtures.js";
import { permissions } from "../src/permissions.js";
import { projections as projectionStore } from "../src/projection.js";
import { startChat } from "../src/server.js";
import {
  durable,
  startTicketEvents,
  stream,
  type TicketEvent,
} from "../src/ticket-events.js";

async function eventually<T>(
  operation: () => Promise<T | undefined>,
  label: string,
) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const result = await operation();
    if (result !== undefined) return result;
    await delay(100);
  }
  throw new Error(label);
}

test("durable JetStream projection deduplicates, reconciles gaps and only notifies current audiences", {
  timeout: 90_000,
}, async (t) => {
  const endpoint = process.env.TEST_NATS_URL;
  const token = process.env.TEST_NATS_TOKEN;
  assert.ok(endpoint && token && process.env.MONGO_URI);
  const broker = { endpoint, token, tls: false };
  const nc = await eventually<NatsConnection>(
    () =>
      connect({
        servers: endpoint,
        token,
        timeout: 500,
        reconnect: false,
      }).catch(() => undefined),
    "NATS unavailable",
  );
  t.after(() => nc.close());
  const manager = await jetstreamManager(nc);
  async function createStream() {
    await manager.streams.add({
      name: stream,
      subjects: ["fixit.ticket.*.v1"],
      retention: RetentionPolicy.Limits,
      storage: StorageType.File,
      max_bytes: 1024 * 1024,
      max_age: 60 * 1e9,
      duplicate_window: 1e9,
    });
  }
  await createStream();
  const fixtures = await startFixtures();
  t.after(() => fixtures.close());
  const mongoUri = `${process.env.MONGO_URI}/events_${randomUUID().replaceAll("-", "")}`;
  const db = await mongoose.createConnection(mongoUri).asPromise();
  t.after(() => db.close());
  assert.ok(db.db);
  const projections = db.db.collection<{
    _id: string;
    version: number;
    eventVersion: number;
    eventId?: string;
    assigneeId: string | null;
  }>("ticket_projections");
  const options = {
    mongoUri,
    authUrl: fixtures.url,
    ticketsUrl: fixtures.url,
    serviceToken: fixtures.serviceToken,
    origin: "http://localhost:8080",
    port: 0,
    broker,
  };
  let chat = await startChat(options);
  t.after(() => chat.close());
  await eventually(
    async () => ((await projections.countDocuments()) === 4 ? true : undefined),
    "Paged snapshot incomplete",
  );

  const notices = new Map<string, unknown[]>();
  async function socketFor(name: string) {
    const socket = io(chat.url, {
      transports: ["websocket"],
      reconnection: false,
      extraHeaders: {
        Origin: options.origin,
        Cookie: `__Host-fixit_session=fixture-${name}`,
      },
    });
    t.after(() => socket.disconnect());
    const received: unknown[] = [];
    notices.set(name, received);
    socket.on("ticket:updated", (event) => received.push(event));
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("connect_error", reject);
    });
    return socket;
  }
  const agent = await socketFor("agent");
  const reporter = await socketFor("reporter");
  const other = await socketFor("other");
  const admin = await socketFor("admin");
  await agent.timeout(2000).emitWithAck("ticket:join", { ticketId });
  const js = jetstream(nc);
  async function publish(event: TicketEvent) {
    const ack = await js.publish(`fixit.${event.type}`, JSON.stringify(event), {
      msgID: event.eventId,
    });
    return ack.seq;
  }
  async function acknowledged(seq: number) {
    await eventually(async () => {
      const info = await manager.consumers.info(stream, durable);
      return info.ack_floor.stream_seq >= seq ? true : undefined;
    }, "Durable consumer did not acknowledge");
  }
  function base(version: number) {
    return {
      eventId: randomUUID(),
      schemaVersion: 1 as const,
      aggregateId: ticketId,
      aggregateVersion: version,
      occurredAt: new Date().toISOString(),
      correlationId: randomUUID(),
    };
  }

  const created: TicketEvent = {
    ...base(1),
    type: "ticket.created.v1",
    payload: { ticketId, reporterId },
  };
  await acknowledged(await publish(created));
  assert.equal(notices.get("admin")?.length, 1);
  assert.equal(notices.get("reporter")?.length, 0);
  assert.equal(notices.get("agent")?.length, 0);
  assert.equal(notices.get("other")?.length, 0);

  fixtures.state.version = 4;
  fixtures.state.assigneeId = otherId;
  const reassigned: TicketEvent = {
    ...base(4),
    type: "ticket.reassigned.v1",
    payload: { ticketId, previousAssigneeId: agentId, assigneeId: otherId },
  };
  const seq = await publish(reassigned);
  await acknowledged(seq);
  assert.deepEqual(notices.get("reporter"), [{ ticketId, version: 4 }]);
  assert.deepEqual(notices.get("other"), [{ ticketId, version: 4 }]);
  assert.equal(notices.get("agent")?.length, 0);
  assert.equal(
    (await agent.timeout(2000).emitWithAck("ticket:join", { ticketId })).error
      .code,
    "NOT_FOUND",
  );
  const current = await projections.findOne({ _id: ticketId });
  assert.equal(current?.version, 4);
  assert.equal(current?.eventVersion, 4);
  assert.equal(current?.eventId, reassigned.eventId);
  assert.equal(current?.assigneeId, otherId);

  // Force broker-level duplicate window to expire: the persistent inbox still suppresses it.
  await delay(1200);
  const duplicateSeq = await publish(reassigned);
  assert.ok(duplicateSeq > seq);
  await acknowledged(duplicateSeq);
  const old: TicketEvent = {
    ...base(3),
    type: "ticket.status-changed.v1",
    payload: { ticketId, from: "ASSIGNED", to: "IN_PROGRESS" },
  };
  await acknowledged(await publish(old));
  assert.equal(notices.get("reporter")?.length, 1);
  assert.equal((await projections.findOne({ _id: ticketId }))?.eventVersion, 4);

  // Ticket service outage: no successful projection or notification until authoritative state is available.
  fixtures.state.ticketsDown = true;
  fixtures.state.version = 5;
  fixtures.state.status = "RESOLVED";
  const resolved: TicketEvent = {
    ...base(5),
    type: "ticket.status-changed.v1",
    payload: { ticketId, from: "IN_PROGRESS", to: "RESOLVED" },
  };
  const pending = await publish(resolved);
  await delay(600);
  assert.equal((await projections.findOne({ _id: ticketId }))?.eventVersion, 4);
  assert.equal(notices.get("reporter")?.length, 1);
  fixtures.state.ticketsDown = false;
  await acknowledged(pending);
  assert.equal(notices.get("reporter")?.length, 2);
  assert.equal(notices.get("agent")?.length, 0);

  // Revocation is checked even for an already connected socket.
  const identity = fixtures.sessions.get("fixture-reporter");
  assert.ok(identity);
  identity.active = false;
  fixtures.state.version = 6;
  fixtures.state.status = "CLOSED";
  const closed: TicketEvent = {
    ...base(6),
    type: "ticket.status-changed.v1",
    payload: { ticketId, from: "RESOLVED", to: "CLOSED" },
  };
  await acknowledged(await publish(closed));
  assert.equal(notices.get("reporter")?.length, 2);
  assert.equal(notices.get("other")?.length, 3);

  // Stream loss and recreation: no event exists for the new version, but snapshot recovers it.
  for (const socket of [agent, reporter, other, admin]) socket.disconnect();
  await chat.close();
  await manager.streams.delete(stream);
  await createStream();
  fixtures.state.version = 7;
  chat = await startChat(options);
  await eventually(
    async () =>
      (await projections.findOne({ _id: ticketId }))?.version === 7
        ? true
        : undefined,
    "Snapshot failed to rebuild after stream loss",
  );
  const recovered = await projections.findOne({ _id: ticketId });
  assert.equal(recovered?.eventVersion, 6);
  assert.equal(recovered?.assigneeId, otherId);

  // A newly created durable and empty Mongo projection must drain retained
  // history silently, then continue notifying for new events.
  await chat.close();
  await manager.consumers.delete(stream, durable);
  const retainedSeq = await publish(closed);
  const fresh = await mongoose
    .createConnection(`${mongoUri}_fresh`)
    .asPromise();
  t.after(() => fresh.close());
  assert.ok(fresh.db);
  const emitted: TicketEvent[] = [];
  const worker = startTicketEvents(
    broker,
    permissions({ ...options, timeoutMs: 3000 }),
    projectionStore(fresh.db),
    async (event) => {
      emitted.push(event);
    },
  );
  t.after(() => worker.close());
  await eventually(
    () => manager.consumers.info(stream, durable).catch(() => undefined),
    "Recreated consumer missing",
  );
  await acknowledged(retainedSeq);
  assert.deepEqual(
    emitted,
    [],
    "Snapshot replay must not generate historical notices",
  );
  fixtures.state.version = 8;
  const live: TicketEvent = {
    ...base(8),
    type: "ticket.status-changed.v1",
    payload: { ticketId, from: "RESOLVED", to: "CLOSED" },
  };
  const liveSeq = await publish(live);
  await acknowledged(liveSeq);
  assert.deepEqual(emitted, [live]);

  // Use a real durable with a smaller retry budget to exercise exhaustion.
  await worker.close();
  await manager.consumers.delete(stream, durable);
  await manager.consumers.add(stream, {
    durable_name: durable,
    filter_subject: "fixit.ticket.*.v1",
    ack_policy: AckPolicy.Explicit,
    max_deliver: 2,
    max_ack_pending: 1,
  });
  const alerts: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => alerts.push(args));
  const recoveryNotices: TicketEvent[] = [];
  const recoveryWorker = startTicketEvents(
    broker,
    permissions({ ...options, timeoutMs: 3000 }),
    projectionStore(fresh.db),
    async (event) => {
      recoveryNotices.push(event);
    },
  );
  t.after(() => recoveryWorker.close());
  await acknowledged(retainedSeq);
  await acknowledged(liveSeq);
  fixtures.state.ticketsDown = true;
  fixtures.state.version = 9;
  const exhausted: TicketEvent = {
    ...base(9),
    type: "ticket.status-changed.v1",
    payload: { ticketId, from: "RESOLVED", to: "CLOSED" },
  };
  const exhaustedSequence = await publish(exhausted);
  await eventually(
    async () =>
      alerts.some(
        ([message, fields]) =>
          message === "Chat ticket event delivery exhausted" &&
          typeof fields === "object" &&
          fields !== null &&
          "sequence" in fields &&
          fields.sequence === exhaustedSequence,
      )
        ? true
        : undefined,
    "Exhausted delivery did not emit an operator diagnostic",
  );
  assert.equal(recoveryNotices.length, 0);
  fixtures.state.ticketsDown = false;
  await recoveryWorker.close();
  const finalWorker = startTicketEvents(
    broker,
    permissions({ ...options, timeoutMs: 3000 }),
    projectionStore(fresh.db),
    async (event) => {
      recoveryNotices.push(event);
    },
  );
  t.after(() => finalWorker.close());
  await eventually(
    async () =>
      (
        await fresh.db
          ?.collection<{ _id: string; version: number }>("ticket_projections")
          .findOne({ _id: ticketId })
      )?.version === 9
        ? true
        : undefined,
    "Snapshot did not recover state after exhausted delivery",
  );
  assert.equal(recoveryNotices.length, 0);
  fixtures.state.version = 10;
  const subsequent: TicketEvent = {
    ...base(10),
    type: "ticket.status-changed.v1",
    payload: { ticketId, from: "RESOLVED", to: "CLOSED" },
  };
  await acknowledged(await publish(subsequent));
  assert.deepEqual(recoveryNotices, [subsequent]);
});
