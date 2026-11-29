import type { Connection } from "mongoose";
import type { z } from "zod";
import type { audience } from "./contracts.js";

export type Audience = z.infer<typeof audience>;
type Projection = Audience & {
  _id: string;
  eventVersion: number;
  eventId?: string;
};

export function projections(db: NonNullable<Connection["db"]>) {
  const collection = db.collection<Projection>("ticket_projections");
  const writeConcern = { w: "majority" as const, j: true };
  async function initialize(ticketId: string, current: Audience) {
    await collection.updateOne(
      { _id: ticketId },
      { $setOnInsert: { ...current, eventVersion: 0 } },
      { upsert: true, writeConcern },
    );
  }
  return {
    async snapshot(ticketId: string, current: Audience) {
      await initialize(ticketId, current);
      await collection.updateOne(
        { _id: ticketId, version: { $lt: current.version } },
        { $set: current },
        { writeConcern },
      );
    },
    async apply(
      ticketId: string,
      current: Audience,
      eventId: string,
      eventVersion: number,
    ) {
      if (current.version < eventVersion)
        throw new Error("Ticket version not yet visible");
      await initialize(ticketId, current);
      const result = await collection.updateOne(
        {
          _id: ticketId,
          eventVersion: { $lt: eventVersion },
          version: { $lte: current.version },
        },
        { $set: { ...current, eventId, eventVersion } },
        { writeConcern },
      );
      if (result.modifiedCount === 1) return true;
      const stored = await collection.findOne({ _id: ticketId });
      if (!stored || stored.eventVersion < eventVersion)
        throw new Error("Concurrent projection advancement");
      return false;
    },
  };
}
