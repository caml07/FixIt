import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";

const engine = process.env.CONTAINER_ENGINE || "podman";
const name = `fixit-chat-test-${randomUUID()}`;
const natsName = `fixit-chat-nats-${randomUUID()}`;
const owned = !process.env.MONGO_URI;
try {
  if (owned) {
    const port = await new Promise((resolve, reject) => {
      const server = createServer();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (!address || typeof address === "string") {
          server.close();
          reject(new Error("Could not reserve a MongoDB port"));
          return;
        }
        server.close((error) =>
          error ? reject(error) : resolve(address.port),
        );
      });
    });
    execFileSync(
      engine,
      [
        "run",
        "-d",
        "--name",
        name,
        "-p",
        `127.0.0.1:${port}:27017`,
        "docker.io/library/mongo:8.0.38-noble",
      ],
      { stdio: "pipe" },
    );
    process.env.MONGO_URI = `mongodb://127.0.0.1:${port}`;
    execFileSync(
      engine,
      [
        "exec",
        name,
        "sh",
        "-c",
        'until mongosh --quiet --eval "db.runCommand({ping:1}).ok" >/dev/null 2>&1; do sleep 1; done',
      ],
      { timeout: 60_000, stdio: "pipe" },
    );
    process.env.TEST_MONGO_CONTAINER = name;
  }
  const natsToken = randomUUID();
  execFileSync(
    engine,
    [
      "run",
      "-d",
      "--name",
      natsName,
      "-p",
      "127.0.0.1::4222",
      "docker.io/library/nats:2.14.10-alpine",
      "-js",
      "-sd",
      "/data",
      "--auth",
      natsToken,
    ],
    { stdio: "pipe" },
  );
  const natsPort = execFileSync(engine, ["port", natsName, "4222/tcp"], {
    encoding: "utf8",
  })
    .trim()
    .split(":")
    .at(-1);
  if (!/^\d+$/.test(natsPort ?? ""))
    throw new Error("Missing local NATS test port");
  process.env.TEST_NATS_URL = `nats://127.0.0.1:${natsPort}`;
  process.env.TEST_NATS_TOKEN = natsToken;
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--test",
      "--test-concurrency=1",
      ...(process.env.FIXIT_COVERAGE === "1"
        ? [
            "--experimental-test-coverage",
            "--test-coverage-include=src/**/*.ts",
          ]
        : []),
      "test/chat.test.ts",
      "test/config.test.ts",
      "test/mongo-ca.test.ts",
      "test/ticket-events.test.ts",
    ],
    { stdio: "inherit", env: process.env },
  );
  process.exitCode = result.status ?? 1;
} finally {
  spawnSync(engine, ["rm", "-fv", natsName], { stdio: "ignore" });
  if (owned) spawnSync(engine, ["rm", "-fv", name], { stdio: "ignore" });
}
