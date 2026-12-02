"use client";

import { useState } from "react";
import { CircleCheck, CircleX, ClipboardList, History } from "lucide-react";
import type { ChatMessage, ChatPlan } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { StatusBadge, type Tone } from "../ui";

const statusBadge: Record<ChatPlan["status"], { tone: Tone; label: string; icon: typeof CircleCheck }> = {
  pending: { tone: "warning", label: "Awaiting approval", icon: ClipboardList },
  approved: { tone: "success", label: "Approved", icon: CircleCheck },
  rejected: { tone: "danger", label: "Changes requested", icon: CircleX },
  superseded: { tone: "neutral", label: "Replaced", icon: History },
};

function Section({ title, items, ordered = false, mono = false }: { title: string; items?: string[]; ordered?: boolean; mono?: boolean }) {
  if (!items?.length) return null;
  const List = ordered ? "ol" : "ul";
  return (
    <div>
      <p className="mb-1.5 text-[11px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">{title}</p>
      <List className={ordered ? "list-decimal space-y-1 pl-5 text-sm marker:text-muted-foreground" : "space-y-1 text-sm"}>
        {items.map((item, index) => (
          <li key={index} className={mono ? "font-mono text-xs break-all" : ordered ? "pl-1" : "flex gap-2 before:mt-2 before:size-1 before:shrink-0 before:rounded-full before:bg-muted-foreground/60"}>
            {item}
          </li>
        ))}
      </List>
    </div>
  );
}

/** A fix plan the agent proposed, with Approve / Request changes while it is pending. */
export function PlanCard({ message, disabled, onDecide }: {
  message: ChatMessage;
  disabled?: boolean;
  onDecide: (decision: "approve" | "reject", note?: string) => Promise<void>;
}) {
  const plan = (message.data ?? {}) as Partial<ChatPlan>;
  const status = plan.status ?? "pending";
  const badge = statusBadge[status];
  const [changing, setChanging] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);

  async function decide(decision: "approve" | "reject") {
    setBusy(decision);
    try {
      await onDecide(decision, decision === "reject" ? note.trim() : undefined);
      setChanging(false);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card className="gap-4 py-4 shadow-xs animate-in fade-in slide-in-from-bottom-1 duration-300">
      <CardHeader className="px-4">
        <CardTitle className="flex items-center gap-2 text-sm"><ClipboardList className="size-4 text-muted-foreground" /> Work plan · {plan.user_request?.title ?? plan.ticket_id ?? "Request"}</CardTitle>
        <CardDescription className="text-xs">{plan.project_name}</CardDescription>
        <CardAction><StatusBadge tone={badge.tone} icon={badge.icon}>{badge.label}</StatusBadge></CardAction>
      </CardHeader>
      <CardContent className="space-y-4 px-4">
        <p className="text-sm leading-relaxed">{plan.summary}</p>
        <Section title="Steps" items={plan.steps} ordered />
        <Section title="Files" items={plan.files} mono />
        <Section title="Tests" items={plan.tests} />
        <Section title="Risks" items={plan.risks} />
        {status === "rejected" && plan.note && <p className="rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">Requested changes: {plan.note}</p>}
      </CardContent>
      {status === "pending" && (
        <CardFooter className="flex-col items-stretch gap-3 border-t px-4 pt-4 [.border-t]:pt-4">
          {changing && (
            <Textarea
              autoFocus
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="What should change? e.g. also handle refunds, don't touch the API"
              aria-label="Requested changes"
              className="min-h-16 text-sm"
              maxLength={4000}
            />
          )}
          <div className="flex flex-wrap justify-end gap-2">
            {changing ? (
              <>
                <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => setChanging(false)}>Cancel</Button>
                <Button variant="outline" size="sm" disabled={disabled || busy !== null || !note.trim()} onClick={() => void decide("reject")}>
                  {busy === "reject" && <Spinner />} Send feedback
                </Button>
              </>
            ) : (
              <>
                <Button variant="outline" size="sm" disabled={disabled || busy !== null} onClick={() => setChanging(true)}>Request changes</Button>
                <Button size="sm" disabled={disabled || busy !== null} onClick={() => void decide("approve")}>
                  {busy === "approve" ? <Spinner /> : <CircleCheck />} Approve & start fix
                </Button>
              </>
            )}
          </div>
        </CardFooter>
      )}
    </Card>
  );
}
