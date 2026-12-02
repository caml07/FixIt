import { setTimeout as delay } from "node:timers/promises";
import {
  AckPolicy,
  type ConsumerInfo,
  DeliverPolicy,
  JetStreamApiCodes,
  JetStreamApiError,
  jetstream,
  jetstreamManager,
} from "@nats-io/jetstream";
import { connect, type NatsConnection } from "@nats-io/transport-node";
import { z } from "zod";
import { status, uuid } from "./contracts.js";
import type { permissions } from "./permissions.js";
import type { projections } from "./projection.js";

export const stream = "FIXIT_TICKET_EVENTS";
export const durable = "chat-ticket-projection-v1";
const subject = "fixit.ticket.*.v1";
const common = {
  eventId: uuid,
  schemaVersion: z.literal(1),
  aggregateId: uuid,
  aggregateVersion: z.number().int().positive(),
  occurredAt: z.iso.datetime(),
  correlationId: uuid,
};
const eventSchema = z.discriminatedUnion("type", [
  z.strictObject({
    ...common,
    type: z.literal("ticket.created.v1"),
    payload: z.strictObject({ ticketId: uuid, reporterId: uuid }),
  }),
  z.strictObject({
    ...common,
    type: z.literal("ticket.claimed.v1"),
    payload: z.strictObject({ ticketId: uuid, assigneeId: uuid }),
  }),
  z.strictObject({
    ...common,
    type: z.literal("ticket.reassigned.v1"),
    payload: z.strictObject({
      ticketId: uuid,
      previousAssigneeId: uuid,
      assigneeId: uuid,
    }),
  }),
  z.strictObject({
    ...common,
    type: z.literal("ticket.status-changed.v1"),
    payload: z.strictObject({ ticketId: uuid, from: status, to: status }),
  }),
]);
export type TicketEvent = z.infer<typeof eventSchema>;
export type BrokerConfig = {
  endpoint: string;
  token: string;
  tls: boolean;
  privateAuth?: { user: string; pass: string; ca: string };
};

export function startTicketEvents(
  config: BrokerConfig,
  access: ReturnType<typeof permissions>,
  projection: ReturnType<typeof projections>,
  notify: (event: TicketEvent) => Promise<void>,
) {
  let stopped = false;
  let connection: NatsConnection | undefined;
  const controller = new AbortController();
  // At startup a snapshot restores current state. Drain the retained prefix
  // silently; subsequent events still notify, including after a reconnect.
  let replay: { created: string; through: number } | undefined;
  async function reconcile() {
    let cursor: string | null = null;
    do {
      const page = await access.snapshot(cursor);
      for (const { ticketId, ...current } of page.items) {
        if (stopped) return;
        await projection.snapshot(ticketId, current);
      }
      if (page.page.nextCursor && page.page.nextCursor === cursor)
        throw new Error("Snapshot cursor did not advance");
      cursor = page.page.nextCursor;
    } while (cursor && !stopped);
  }
  async function consume() {
    while (!stopped) {
      try {
        connection = await connect({
          servers: config.endpoint,
          ...(config.privateAuth
            ? {
                user: config.privateAuth.user,
                pass: config.privateAuth.pass,
                inboxPrefix: "_INBOX.chat",
                tls: { ca: config.privateAuth.ca, handshakeFirst: true },
              }
            : { token: config.token, tls: config.tls ? {} : null }),
          timeout: 2000,
          reconnect: false,
        });
        if (stopped) break;
        const manager = await jetstreamManager(connection);
        const info = await manager.streams.info(stream);
        if (!replay || replay.created !== info.created)
          replay = { created: info.created, through: info.state.last_seq };
        const replayThrough = replay.through;
        let consumerInfo: ConsumerInfo;
        try {
          consumerInfo = await manager.consumers.info(stream, durable);
        } catch (error) {
          if (
            config.privateAuth ||
            !(error instanceof JetStreamApiError) ||
            error.code !== JetStreamApiCodes.ConsumerNotFound
          )
            throw error;
          consumerInfo = await manager.consumers.add(stream, {
            durable_name: durable,
            filter_subject: subject,
            deliver_policy: DeliverPolicy.All,
            ack_policy: AckPolicy.Explicit,
            ack_wait: 60 * 1e9,
            max_deliver: 10,
            max_ack_pending: 1,
          });
        }
        const maxDeliver = consumerInfo.config.max_deliver;
        if (!maxDeliver || maxDeliver < 1) {
          console.error("Chat durable requires a finite delivery budget");
          throw new Error("Invalid durable retry policy");
        }
        const consumer = await jetstream(connection).consumers.get(
          stream,
          durable,
        );
        await reconcile();
        let nextSnapshot = Date.now() + 60_000;
        console.info("Chat ticket projection ready");
        while (!stopped) {
          if (Date.now() >= nextSnapshot) {
            await reconcile();
            nextSnapshot = Date.now() + 60_000;
          }
          const message = await consumer.next({ expires: 1000 });
          if (!message) continue;
          let event: TicketEvent;
          try {
            event = eventSchema.parse(message.json());
            if (
              event.payload.ticketId !== event.aggregateId ||
              message.subject !== `fixit.${event.type}` ||
              message.headers?.get("Nats-Msg-Id") !== event.eventId
            )
              throw new Error("Invalid event envelope");
          } catch {
            console.warn("Chat rejected malformed ticket event", {
              sequence: message.seq,
            });
            message.term("invalid ticket event");
            continue;
          }
          try {
            const current = await access.audience(event.aggregateId);
            const applied = await projection.apply(
              event.aggregateId,
              current,
              event.eventId,
              event.aggregateVersion,
            );
            if (applied && message.seq > replayThrough) await notify(event);
            if (!(await message.ackAck()))
              throw new Error("JetStream ACK not confirmed");
          } catch {
            const delivery = message.info.deliveryCount;
            if (delivery >= maxDeliver) {
              console.error("Chat ticket event delivery exhausted", {
                sequence: message.seq,
                eventId: event.eventId,
                delivery,
              });
            } else {
              console.warn("Chat ticket event pending reconciliation", {
                sequence: message.seq,
                delivery,
              });
            }
            // Never ACK failed processing; JetStream stops at MaxDeliver.
            message.nak(2000);
          }
        }
      } catch {
        if (!stopped)
          console.warn("Chat ticket projection unavailable; retrying");
      } finally {
        await connection?.close().catch(() => undefined);
        connection = undefined;
      }
      if (!stopped)
        await delay(2000, undefined, { signal: controller.signal }).catch(
          () => undefined,
        );
    }
  }
  const worker = consume();
  return {
    async close() {
      stopped = true;
      controller.abort();
      await connection?.close().catch(() => undefined);
      await worker;
    },
  };
}
