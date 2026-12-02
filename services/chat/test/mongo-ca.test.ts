import assert from "node:assert/strict";
import { access, readFile, stat } from "node:fs/promises";
import { test } from "node:test";
import { materializeMongoCa } from "../src/mongo-ca.js";

test("Mongo CA material is written privately and removed on cleanup", {
  skip: process.platform === "win32",
}, async () => {
  const pem =
    "-----BEGIN CERTIFICATE-----\nsynthetic-ca\n-----END CERTIFICATE-----\n";
  const material = await materializeMongoCa(pem);
  try {
    assert.equal(await readFile(material.path, "utf8"), pem);
    const directoryMode = (await stat(material.directory)).mode & 0o777;
    const fileMode = (await stat(material.path)).mode & 0o777;
    assert.equal(directoryMode, 0o700);
    assert.equal(fileMode, 0o600);
  } finally {
    await material.cleanup();
  }
  await assert.rejects(access(material.path));
  await material.cleanup();
});
