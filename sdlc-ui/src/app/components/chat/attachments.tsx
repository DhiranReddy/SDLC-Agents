"use client";

import { useEffect, useState } from "react";
import { FileText, TriangleAlert, X } from "lucide-react";
import { api, type ChatAttachment } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export const MAX_ATTACHMENTS = 5;
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const ATTACHMENT_ACCEPT = "image/png,image/jpeg,image/gif,image/webp,text/*,application/json,.log,.md,.txt,.csv,.json";

const TEXT_EXTENSIONS = /\.(log|md|txt|csv|json)$/i;
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/** Why a file can't be attached, or null when it can (the server re-checks). */
export function attachmentProblem(file: File): string | null {
  const supported = IMAGE_TYPES.includes(file.type) || file.type.startsWith("text/") || file.type === "application/json" || TEXT_EXTENSIONS.test(file.name);
  if (!supported) return `${file.name || "This file"}: only images (PNG, JPEG, GIF, WebP) and text files can be attached`;
  if (file.size > MAX_ATTACHMENT_BYTES) return `${file.name}: files can be at most 5 MB`;
  if (!file.size) return `${file.name}: the file is empty`;
  return null;
}

export interface PendingAttachment {
  key: string;
  file: File;
  preview: string | null;
  status: "uploading" | "ready" | "error";
  id?: string;
  error?: string;
}

export const formatBytes = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** Files picked for the next message: thumbnails for images, removable before sending. */
export function PendingAttachments({ items, onRemove }: { items: PendingAttachment[]; onRemove: (key: string) => void }) {
  if (!items.length) return null;
  return (
    <div className="flex flex-wrap gap-2 px-3 pt-3">
      {items.map((item) => (
        <div
          key={item.key}
          className={cn("group/chip relative flex h-12 max-w-56 items-center gap-2 rounded-lg border bg-background pr-7 text-xs", item.preview ? "pl-1" : "pl-2.5", item.status === "error" && "border-destructive/50")}
        >
          {item.preview
            ? <img src={item.preview} alt="" className="size-10 shrink-0 rounded-md object-cover" />
            : <FileText className="size-4 shrink-0 text-muted-foreground" />}
          <span className="grid min-w-0">
            <span className="truncate font-medium">{item.file.name || "Pasted image"}</span>
            <span className={cn("flex items-center gap-1 truncate", item.status === "error" ? "text-destructive" : "text-muted-foreground")}>
              {item.status === "uploading" && <><Spinner className="size-3" /> Uploading…</>}
              {item.status === "ready" && formatBytes(item.file.size)}
              {item.status === "error" && <><TriangleAlert className="size-3" /> {item.error ?? "Upload failed"}</>}
            </span>
          </span>
          <button
            type="button"
            onClick={() => onRemove(item.key)}
            aria-label={`Remove ${item.file.name || "attachment"}`}
            className="absolute top-1 right-1 grid size-5 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
          >
            <X className="size-3" />
          </button>
        </div>
      ))}
    </div>
  );
}

/** Object URL for a stored attachment, fetched with the user's token. */
function useAttachmentUrl(id: string, enabled: boolean): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let objectUrl: string | null = null;
    let cancelled = false;
    void api.chatAttachmentBlob(id).then((blob) => {
      if (cancelled) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    }).catch(() => undefined);
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id, enabled]);
  return url;
}

async function openAttachment(attachment: ChatAttachment) {
  const tab = window.open("", "_blank");
  try {
    const blob = await api.chatAttachmentBlob(attachment.id);
    const url = URL.createObjectURL(blob);
    if (tab) tab.location.href = url;
    else window.location.assign(url);
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch {
    tab?.close();
  }
}

function SentAttachment({ attachment }: { attachment: ChatAttachment }) {
  const image = attachment.mime_type.startsWith("image/");
  const url = useAttachmentUrl(attachment.id, image);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={() => void openAttachment(attachment)}
          className={cn(
            "overflow-hidden rounded-lg border bg-background text-left text-xs transition-colors hover:border-ring/60 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none",
            image ? "size-20" : "flex h-10 max-w-52 items-center gap-2 px-2.5",
          )}
          aria-label={`Open ${attachment.file_name}`}
        >
          {image
            ? url ? <img src={url} alt={attachment.file_name} className="size-full object-cover" /> : <span className="grid size-full place-items-center"><Spinner className="size-3.5 text-muted-foreground" /></span>
            : <><FileText className="size-4 shrink-0 text-muted-foreground" /><span className="truncate font-medium">{attachment.file_name}</span></>}
        </button>
      </TooltipTrigger>
      <TooltipContent>{attachment.file_name} · {formatBytes(attachment.size_bytes)}</TooltipContent>
    </Tooltip>
  );
}

/** Files sent with a user message; images open full size in a new tab. */
export function SentAttachments({ items }: { items?: ChatAttachment[] }) {
  if (!items?.length) return null;
  return (
    <div className="flex flex-wrap justify-end gap-2">
      {items.map((attachment) => <SentAttachment key={attachment.id} attachment={attachment} />)}
    </div>
  );
}
