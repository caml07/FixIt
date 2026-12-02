import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function materializeMongoCa(pem: string) {
  if (process.platform === "win32") {
    throw new Error(
      "MongoDB CA files require a Linux filesystem with private POSIX modes",
    );
  }
  const directory = await mkdtemp(join(tmpdir(), "fixit-chat-mongo-ca-"));
  const path = join(directory, "ca.pem");
  try {
    await chmod(directory, 0o700);
    await writeFile(path, pem, { encoding: "utf8", flag: "wx", mode: 0o600 });
    await chmod(path, 0o600);
  } catch {
    await rm(directory, { recursive: true, force: true });
    throw new Error("Could not prepare MongoDB CA trust material");
  }
  let cleaned = false;
  return {
    directory,
    path,
    async cleanup() {
      if (cleaned) return;
      cleaned = true;
      await rm(directory, { recursive: true, force: true });
    },
  };
}
