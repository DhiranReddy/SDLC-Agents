"use client";

import { relativeTime } from "@/lib/format";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** Relative time ("3 hours ago") with the absolute local time in a tooltip. */
export function TimeAgo({ value, fallback = "Never" }: { value: string | null; fallback?: string }) {
  if (!value) return <span className="text-muted-foreground">{fallback}</span>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <time dateTime={value} className="whitespace-nowrap text-muted-foreground tabular-nums">{relativeTime(value)}</time>
      </TooltipTrigger>
      <TooltipContent>{new Date(value).toLocaleString()}</TooltipContent>
    </Tooltip>
  );
}
