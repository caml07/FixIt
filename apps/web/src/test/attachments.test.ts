import { describe, expect, it } from "vitest";
import { validateAttachmentBatch } from "../lib/attachments";
import type { TicketAttachment } from "../lib/types";

function file(name: string, type: string, size: number): File {
  return { name, type, size } as File;
}

function attachment(contentType: string, sizeBytes: number): TicketAttachment {
  return {
    id: `${contentType}-${sizeBytes}`,
    contentType,
    sizeBytes,
    uploadedAt: "2026-11-28T18:30:00.000Z",
  };
}

describe("shared evidence validation", () => {
  it("accepts supported images and MP4 within the same limits used by both forms", () => {
    expect(
      validateAttachmentBatch([
        file("photo.webp", "image/webp", 5 * 1024 * 1024),
        file("clip.mp4", "video/mp4", 25 * 1024 * 1024),
      ]),
    ).toBeNull();
  });

  it("rejects unsupported media with HTTP 415 semantics", () => {
    expect(
      validateAttachmentBatch([file("archive.zip", "application/zip", 1024)]),
    ).toMatchObject({
      status: 415,
      code: "UNSUPPORTED_MEDIA_TYPE",
    });
  });

  it("rejects per-file and combined-size violations with HTTP 413 semantics", () => {
    expect(
      validateAttachmentBatch([file("photo.png", "image/png", 5 * 1024 * 1024 + 1)]),
    ).toMatchObject({ status: 413, code: "PAYLOAD_TOO_LARGE" });
    expect(
      validateAttachmentBatch(
        [file("last.png", "image/png", 1024)],
        [attachment("image/png", 50 * 1024 * 1024)],
      ),
    ).toMatchObject({ status: 413, code: "TOTAL_PAYLOAD_TOO_LARGE" });
  });

  it("enforces five total files and two total videos", () => {
    expect(
      validateAttachmentBatch(
        [file("sixth.png", "image/png", 1024)],
        [
          attachment("image/png", 1024),
          attachment("image/png", 1024),
          attachment("image/png", 1024),
          attachment("image/png", 1024),
          attachment("image/png", 1024),
        ],
      ),
    ).toMatchObject({ status: 422, code: "ATTACHMENT_LIMIT" });
    expect(
      validateAttachmentBatch(
        [file("second.mp4", "video/mp4", 1024)],
        [attachment("video/mp4", 1024), attachment("video/mp4", 1024)],
      ),
    ).toMatchObject({ status: 422, code: "VIDEO_LIMIT" });
  });
});
