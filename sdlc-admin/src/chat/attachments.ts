import type Anthropic from "@anthropic-ai/sdk";
import { randomUUID } from "node:crypto";
import { badRequest } from "../errors.js";
import { storage } from "../storage/index.js";

export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_MESSAGE = 5;
/** Text attachments are cut to this many characters before they go to the model. */
export const MAX_ATTACHMENT_TEXT = 100_000;

const IMAGE_SIGNATURES: Record<string, (bytes: Buffer) => boolean> = {
  "image/png": (bytes) => bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  "image/jpeg": (bytes) => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
  "image/gif": (bytes) => /^GIF8[79]a/.test(bytes.subarray(0, 6).toString("latin1")),
  "image/webp": (bytes) => bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP",
};
const TEXT_TYPES = new Set(["text/plain", "text/markdown", "text/csv", "application/json"]);
const TEXT_EXTENSIONS: Record<string, string> = { ".log": "text/plain", ".txt": "text/plain", ".md": "text/markdown", ".csv": "text/csv", ".json": "application/json" };

export type ImageMediaType = "image/png" | "image/jpeg" | "image/gif" | "image/webp";
export const isImage = (mimeType: string): mimeType is ImageMediaType => mimeType in IMAGE_SIGNATURES;

export interface AttachmentUpload {
  file_name: string;
  mime_type: string;
  data_base64: string;
}

/**
 * Checks an upload is an image (png/jpeg/gif/webp, verified by its signature) or a text-like file within the size
 * limit. Text files are stored as text/plain, text/markdown, text/csv or application/json so they are never served
 * as active content.
 */
export function validateAttachment(input: AttachmentUpload): { file_name: string; mime_type: string; content: Buffer } {
  // eslint-disable-next-line no-control-regex -- strip control characters from uploaded file names
  const fileName = input.file_name.trim().replace(/[\\/]/g, "_").replace(/[\x00-\x1f]/g, "").slice(0, 255);
  if (!fileName) throw badRequest("file_name is required");
  const base64 = input.data_base64.replace(/^data:[^,]*,/, "").replace(/\s/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) throw badRequest("data_base64 is not valid base64");
  const content = Buffer.from(base64, "base64");
  if (!content.length) throw badRequest("The file is empty");
  if (content.length > MAX_ATTACHMENT_BYTES) throw badRequest(`Files can be at most ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB`);

  const declared = input.mime_type.trim().toLowerCase().split(";")[0];
  if (isImage(declared)) {
    if (!IMAGE_SIGNATURES[declared](content)) throw badRequest(`The file is not a valid ${declared.slice(6).toUpperCase()} image`);
    return { file_name: fileName, mime_type: declared, content };
  }
  const extension = /\.[a-z0-9]+$/i.exec(fileName)?.[0].toLowerCase() ?? "";
  let mimeType: string | null = null;
  if (TEXT_TYPES.has(declared)) mimeType = declared;
  else if (declared.startsWith("text/")) mimeType = "text/plain";
  else if (TEXT_EXTENSIONS[extension]) mimeType = TEXT_EXTENSIONS[extension];
  if (!mimeType) throw badRequest("Only images (PNG, JPEG, GIF, WebP) and text files (.txt, .log, .md, .csv, .json) can be attached");
  if (content.includes(0)) throw badRequest("The file does not look like text");
  return { file_name: fileName, mime_type: mimeType, content };
}

export function checkAttachmentCount(count: number): void {
  if (count > MAX_ATTACHMENTS_PER_MESSAGE) throw badRequest(`Attach at most ${MAX_ATTACHMENTS_PER_MESSAGE} files per message`);
}

/** Writes an upload's bytes to blob storage; the row keeps only the returned key. */
export async function storeAttachmentContent(sessionId: string, content: Buffer, mimeType: string): Promise<string> {
  const key = `chat/${sessionId}/${randomUUID()}`;
  await storage().put(key, content, mimeType);
  return key;
}

/** Bytes of an attachment row: inline `content` for rows written before blob storage, else read from storage. */
export async function attachmentContent(row: { content: Buffer | null; storage_key: string | null }): Promise<Buffer> {
  if (row.content) return row.content;
  if (!row.storage_key) throw new Error("attachment has no content");
  return storage().get(row.storage_key);
}

/** Content blocks that show attachments to the model: images as images, text files inline. */
export function attachmentBlocks(files: Array<{ file_name: string; mime_type: string; content: Buffer }>): Anthropic.Messages.ContentBlockParam[] {
  return files.map((file) => {
    if (isImage(file.mime_type)) {
      return { type: "image", source: { type: "base64", media_type: file.mime_type, data: file.content.toString("base64") } };
    }
    let text = file.content.toString("utf8");
    if (text.length > MAX_ATTACHMENT_TEXT) text = `${text.slice(0, MAX_ATTACHMENT_TEXT)}\n[… truncated, ${text.length - MAX_ATTACHMENT_TEXT} more characters]`;
    return { type: "text", text: `Attached file ${file.file_name}:\n\`\`\`\n${text}\n\`\`\`` };
  });
}

/** Stands in for a file from an earlier turn so the model knows it existed without re-reading it. */
export function attachmentNote(files: Array<{ file_name: string; mime_type: string }>): Anthropic.Messages.ContentBlockParam[] {
  if (!files.length) return [];
  const names = files.map((file) => `${file.file_name} (${file.mime_type})`).join(", ");
  return [{ type: "text", text: `[Earlier attached: ${names}. The content was shown in that turn and is not repeated; ask the user to re-attach if you need it again.]` }];
}
