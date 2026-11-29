import { connect } from "../../services/tickets/node_modules/@nats-io/transport-node/lib/mod.js";
import { jetstreamManager, RetentionPolicy, StorageType } from "../../services/tickets/node_modules/@nats-io/jetstream/lib/mod.js";

const port = process.env.FIXIT_NATS_PORT;
const token = process.env.FIXIT_NATS_TOKEN;
if (!port || !token) throw new Error("Local broker configuration missing");
let connection;
for (let attempt = 0; attempt < 30 && !connection; attempt++) {
  try {
    connection = await connect({ servers: `tls://localhost:${port}`, token, tls: {}, timeout: 1000, reconnect: false });
  } catch {
    await new Promise(resolve => setTimeout(resolve, 500));
  }
}
if (!connection) throw new Error("Local TLS NATS broker not ready");
try {
  const manager = await jetstreamManager(connection);
  await manager.streams.add({ name: "FIXIT_TICKET_EVENTS", subjects: ["fixit.ticket.*.v1"], retention: RetentionPolicy.Limits, storage: StorageType.File, max_bytes: 32 * 1024 * 1024, max_age: 3600 * 1e9, duplicate_window: 120 * 1e9 });
  console.log("PASS: TLS JetStream provisioned");
} finally {
  await connection.close();
}
