import type { TicketAttachment } from "./types";

export const attachmentAccept = "image/jpeg,image/png,image/webp,video/mp4";

export const attachmentLimits = {
  files: 5,
  videos: 2,
  imageBytes: 5 * 1024 * 1024,
  videoBytes: 25 * 1024 * 1024,
  totalBytes: 50 * 1024 * 1024,
} as const;

export interface AttachmentValidationError {
  status: 413 | 415 | 422;
  code: string;
  message: string;
}

export function validateAttachmentBatch(
  incoming: File[],
  existing: TicketAttachment[] = [],
): AttachmentValidationError | null {
  if (existing.length + incoming.length > attachmentLimits.files) {
    return {
      status: 422,
      code: "ATTACHMENT_LIMIT",
      message: "A ticket can include up to five files.",
    };
  }

  const existingVideos = existing.filter(
    (item) => item.contentType === "video/mp4",
  ).length;
  const incomingVideos = incoming.filter((file) => file.type === "video/mp4").length;
  if (existingVideos + incomingVideos > attachmentLimits.videos) {
    return {
      status: 422,
      code: "VIDEO_LIMIT",
      message: "A ticket can include up to two videos.",
    };
  }

  for (const file of incoming) {
    const isImage = ["image/jpeg", "image/png", "image/webp"].includes(file.type);
    const isVideo = file.type === "video/mp4";
    if (!isImage && !isVideo) {
      return {
        status: 415,
        code: "UNSUPPORTED_MEDIA_TYPE",
        message: `${file.name} is not an accepted file type. Use JPEG, PNG, WebP or MP4.`,
      };
    }
    const limit = isVideo ? attachmentLimits.videoBytes : attachmentLimits.imageBytes;
    if (file.size > limit) {
      return {
        status: 413,
        code: "PAYLOAD_TOO_LARGE",
        message: isVideo
          ? `${file.name} is larger than 25 MiB.`
          : `${file.name} is larger than 5 MiB.`,
      };
    }
  }

  const totalBytes =
    existing.reduce((total, item) => total + item.sizeBytes, 0) +
    incoming.reduce((total, file) => total + file.size, 0);
  if (totalBytes > attachmentLimits.totalBytes) {
    return {
      status: 413,
      code: "TOTAL_PAYLOAD_TOO_LARGE",
      message: "The combined evidence size cannot exceed 50 MiB.",
    };
  }

  return null;
}
