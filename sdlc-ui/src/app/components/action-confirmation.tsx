"use client";

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

export interface PendingAction {
  title: string;
  description: string;
  label: string;
  destructive?: boolean;
  run: () => Promise<void>;
}

export function ActionConfirmation({ action, onClose, busy }: { action: PendingAction | null; onClose: () => void; busy: boolean }) {
  return <AlertDialog open={Boolean(action)} onOpenChange={(open) => { if (!open) onClose(); }}>
    <AlertDialogContent>
      <AlertDialogHeader><AlertDialogTitle>{action?.title}</AlertDialogTitle><AlertDialogDescription>{action?.description}</AlertDialogDescription></AlertDialogHeader>
      <AlertDialogFooter><AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel><AlertDialogAction disabled={busy} variant={action?.destructive ? "destructive" : "default"} onClick={() => { if (action) void action.run(); }}>
        {action?.label}
      </AlertDialogAction></AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}
