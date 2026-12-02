import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import {
  createAttachmentStorage,
  FileAttachmentStorage,
  S3AttachmentStorage,
} from "../dist/attachment-storage.js";

const key = "123e4567-e89b-42d3-a456-426614174000";

class FakeS3 {
  calls = [];
  result;
  failure;

  async send(command) {
    this.calls.push(command);
    if (this.failure) throw this.failure;
    return this.result;
  }
}

test("S3 storage writes private attachment keys with explicit encryption", async () => {
  const client = new FakeS3();
  const storage = new S3AttachmentStorage("fixit-private-evidence", client);
  const bytes = Buffer.from("synthetic evidence bytes");

  await storage.put(key, bytes);

  assert.equal(client.calls.length, 1);
  assert.ok(client.calls[0] instanceof PutObjectCommand);
  assert.deepEqual(client.calls[0].input, {
    Bucket: "fixit-private-evidence",
    Key: `attachments/${key}`,
    Body: bytes,
    ContentLength: bytes.length,
    ServerSideEncryption: "AES256",
    IfNoneMatch: "*",
  });
});

test("S3 storage retrieves a size-checked stream and deletes the object", async () => {
  const client = new FakeS3();
  const bytes = Buffer.from("synthetic evidence bytes");
  client.result = { Body: Readable.from([bytes]), ContentLength: bytes.length };
  const storage = new S3AttachmentStorage("fixit-private-evidence", client);

  const chunks = [];
  for await (const chunk of await storage.open(key, bytes.length)) chunks.push(chunk);
  assert.deepEqual(Buffer.concat(chunks), bytes);
  assert.ok(client.calls[0] instanceof GetObjectCommand);
  assert.equal(client.calls[0].input.Key, `attachments/${key}`);

  await storage.remove(key);
  assert.ok(client.calls[1] instanceof DeleteObjectCommand);
  assert.equal(client.calls[1].input.Key, `attachments/${key}`);
});

test("S3 storage rejects invalid keys and unexpected object sizes", async () => {
  const client = new FakeS3();
  const storage = new S3AttachmentStorage("fixit-private-evidence", client);

  await assert.rejects(storage.put("../outside", Buffer.from("x")));
  await assert.rejects(storage.open("../outside", 1));
  await assert.rejects(storage.remove("../outside"));
  assert.equal(client.calls.length, 0);

  client.result = { Body: Readable.from([Buffer.from("wrong")]), ContentLength: 5 };
  await assert.rejects(storage.open(key, 4), /inconsistent/);
});

test("S3 storage propagates upload, download, and delete failures", async () => {
  const client = new FakeS3();
  const storage = new S3AttachmentStorage("fixit-private-evidence", client);
  const unavailable = new Error("synthetic S3 failure");
  client.failure = unavailable;

  await assert.rejects(storage.put(key, Buffer.from("x")), unavailable);
  await assert.rejects(storage.open(key, 1), unavailable);
  await assert.rejects(storage.remove(key), unavailable);
});

test("S3 storage validates bucket names", () => {
  assert.throws(() => new S3AttachmentStorage("../bucket"), /bucket/);
  assert.throws(() => new S3AttachmentStorage("bad..bucket"), /bucket/);
});

test("Tickets chooses exactly one configured storage backend", () => {
  const directory = join(tmpdir(), "fixit-private-evidence");
  assert.equal(createAttachmentStorage({ bucket: "fixit-private-evidence" }) instanceof S3AttachmentStorage, true);
  assert.equal(createAttachmentStorage({ directory }) instanceof FileAttachmentStorage, true);
  assert.equal(createAttachmentStorage({}), undefined);
  assert.throws(() =>
    createAttachmentStorage({ directory, bucket: "fixit-private-evidence" }),
    /one attachment storage backend/,
  );
});
