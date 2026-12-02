import { constants } from "node:fs";
import { open, rm } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { Readable } from "node:stream";
import { GetObjectCommand, PutObjectCommand, DeleteObjectCommand, S3Client } from "@aws-sdk/client-s3";

export const attachmentKey = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AttachmentStorage {
  put(key: string, bytes: Buffer): Promise<void>;
  open(key: string, size: number): Promise<Readable>;
  remove(key: string): Promise<void>;
}

type S3Command = PutObjectCommand | GetObjectCommand | DeleteObjectCommand;
export interface S3CommandClient {
  send(command: S3Command): Promise<unknown>;
}

export interface AttachmentStorageConfig {
  directory?: string;
  bucket?: string;
}

export function createAttachmentStorage(config: AttachmentStorageConfig): AttachmentStorage | undefined {
  if (config.directory && config.bucket) throw new Error("Configure one attachment storage backend.");
  if (config.bucket) return new S3AttachmentStorage(config.bucket);
  if (config.directory) return new FileAttachmentStorage(config.directory);
  return undefined;
}

export class S3AttachmentStorage implements AttachmentStorage {
  private readonly client: S3CommandClient;

  constructor(private readonly bucket: string, client?: S3CommandClient) {
    if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) || bucket.includes("..")) {
      throw new Error("Invalid private attachment bucket.");
    }
    this.client = client ?? new S3Client({});
  }

  private objectKey(key: string) {
    if (!attachmentKey.test(key)) throw new Error("Invalid attachment storage key.");
    return `attachments/${key}`;
  }

  async put(key: string, bytes: Buffer) {
    await this.client.send(new PutObjectCommand({
      Bucket: this.bucket,
      Key: this.objectKey(key),
      Body: bytes,
      ContentLength: bytes.length,
      ServerSideEncryption: "AES256",
      IfNoneMatch: "*",
    }));
  }

  async open(key: string, size: number) {
    const response = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: this.objectKey(key) })) as {
      Body?: Readable | ReadableStream<Uint8Array>;
      ContentLength?: number;
    };
    if (!response.Body || response.ContentLength !== size) {
      if (response.Body && "destroy" in response.Body) response.Body.destroy();
      else if (response.Body && "cancel" in response.Body) await response.Body.cancel().catch(() => {});
      throw new Error("Attachment storage is inconsistent.");
    }
    return response.Body instanceof Readable
      ? response.Body
      : Readable.from(response.Body as AsyncIterable<Uint8Array>);
  }

  async remove(key: string) {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: this.objectKey(key) }));
  }
}

export class FileAttachmentStorage implements AttachmentStorage {
  constructor(private readonly directory: string) {
    if (!isAbsolute(directory)) throw new Error("Attachment storage must use an absolute private directory.");
  }

  private path(key: string) {
    if (!attachmentKey.test(key)) throw new Error("Invalid attachment storage key.");
    return join(this.directory, key);
  }

  async put(key: string, bytes: Buffer) {
    const path = this.path(key);
    const file = await open(path, "wx", 0o600);
    try {
      try {
        await file.writeFile(bytes);
        await file.sync();
      } finally {
        await file.close();
      }
    } catch (error) {
      await rm(path, { force: true }).catch((cleanupError: unknown) => {
        throw new AggregateError([error, cleanupError], "Incomplete attachment requires cleanup.");
      });
      throw error;
    }
  }

  async open(key: string, size: number) {
    const file = await open(this.path(key), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size !== size) throw new Error("Attachment storage is inconsistent.");
      return file.createReadStream();
    } catch (error) {
      await file.close();
      throw error;
    }
  }

  async remove(key: string) {
    await rm(this.path(key), { force: true });
  }
}
