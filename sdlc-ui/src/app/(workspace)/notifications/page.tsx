"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Bell, Check, CircleAlert, Inbox, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { api, type InboxNotification, type NotificationEvent } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { EmptyBlock, Page, PageHeader } from "../../components/ui";

const eventLabels: Record<NotificationEvent, string> = {
  fix_started: "Fix started",
  input_needed: "Agent needs your input",
  fix_prepared: "Fix prepared",
  fix_ready: "Fix ready for review",
  fix_failed: "Fix failed",
  pr_raised: "Pull request raised",
  pr_merged: "Pull request merged",
  pr_closed: "Pull request closed",
  review_approved: "Changes approved",
  review_changes_requested: "Changes requested",
};

export default function NotificationsPage() {
  const [items, setItems] = useState<InboxNotification[]>([]);
  const [unread, setUnread] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      const result = await api.notificationInbox();
      setItems(result.items);
      setUnread(result.unread);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 15000);
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [load]);

  async function markAllRead() {
    try {
      await api.markAllNotificationsRead();
      setItems((current) => current.map((item) => ({ ...item, read_at: item.read_at ?? new Date().toISOString() })));
      setUnread(0);
      toast.success("All notifications marked as read.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function markRead(item: InboxNotification) {
    if (item.read_at) return;
    try {
      await api.markNotificationRead(item.id);
      setItems((current) => current.map((entry) => entry.id === item.id ? { ...entry, read_at: new Date().toISOString() } : entry));
      setUnread((count) => Math.max(0, count - 1));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  return (
    <Page narrow>
      <PageHeader
        eyebrow="Your updates"
        title="Notifications"
        description={unread ? `${unread} unread update${unread === 1 ? "" : "s"} in this workspace.` : "Review requests, fix runs and pull request updates for the selected workspace."}
        actions={
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => void load()}><RefreshCw /> Refresh</Button>
            <Button variant="outline" size="sm" disabled={!unread} onClick={() => void markAllRead()}><Check /> Mark all read</Button>
          </div>
        }
      />
      {error && <Alert variant="destructive"><CircleAlert /><AlertDescription>{error}</AlertDescription></Alert>}
      {loading ? (
        <Card><CardContent className="py-12 text-center text-sm text-muted-foreground" role="status">Loading notifications…</CardContent></Card>
      ) : items.length === 0 ? (
        <EmptyBlock icon={Inbox} title="You're all caught up" className="py-16">
          Team review requests, run progress and pull request updates will show up here.
        </EmptyBlock>
      ) : (
        <div className="grid gap-2">
          {items.map((item) => (
            <Card key={item.id} className={item.read_at ? "" : "border-primary/25 bg-muted/30"}>
              <CardContent className="flex items-start gap-3 p-4">
                <span className="mt-1 grid size-8 shrink-0 place-items-center rounded-lg bg-secondary text-muted-foreground">
                  <Bell className="size-4" aria-hidden="true" />
                </span>
                <Link href={`/runs/${item.run_id}?team=${encodeURIComponent(item.org_id)}`} onClick={() => void markRead(item)} className="min-w-0 flex-1 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{eventLabels[item.event]}</span>
                    {!item.read_at && <Badge variant="secondary">New</Badge>}
                  </span>
                  <span className="mt-1 block truncate text-sm text-muted-foreground">{item.project} · {item.ticket_id}: {item.ticket_title}</span>
                  <span className="mt-1 block text-xs text-muted-foreground">{relativeTime(item.created_at)}</span>
                </Link>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </Page>
  );
}
