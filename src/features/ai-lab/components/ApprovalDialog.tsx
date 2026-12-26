import type { ApprovalRequest } from '@shared/agent-lab';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

export type ApprovalDecision = 'approved' | 'denied';

/**
 * Asks before AI Lab does something that can change or send something. Built
 * on the Radix AlertDialog: focus is trapped, starts on Deny (the safe choice),
 * Escape denies, and focus returns to where it was when the dialog closes.
 * The owner unmounts it once resolved; give it a `key` per request so a queued
 * request gets a fresh dialog.
 */
export function ApprovalDialog({
  title,
  description,
  details,
  approveLabel,
  denyLabel,
  onResolve,
}: {
  title: string;
  description: ReactNode;
  details: string;
  approveLabel: string;
  denyLabel: string;
  onResolve: (decision: ApprovalDecision) => void;
}) {
  const denyRef = useRef<HTMLButtonElement>(null);
  // The owner unmounts the dialog once resolved (it never sees a "closed"
  // state), so restore focus here: to where it was, if it is still there.
  const [returnFocus] = useState(() =>
    typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null)
  );
  useEffect(
    () => () => {
      setTimeout(() => {
        if (returnFocus?.isConnected && !returnFocus.hasAttribute('disabled')) {
          returnFocus.focus();
        }
      }, 0);
    },
    [returnFocus]
  );
  // Resolve once: the Action/Cancel click and the close that follows it both report.
  const resolved = useRef(false);
  const resolve = (decision: ApprovalDecision) => {
    if (resolved.current) return;
    resolved.current = true;
    onResolve(decision);
  };
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) resolve('denied');
      }}
    >
      <AlertDialogContent
        className="max-w-lg gap-3 p-4"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          denyRef.current?.focus();
        }}
        onEscapeKeyDown={() => resolve('denied')}
      >
        <AlertDialogHeader>
          <AlertDialogTitle className="text-sp-14">{title}</AlertDialogTitle>
          <AlertDialogDescription className="text-sp-12">{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <pre className="max-h-48 overflow-auto rounded-sp-btn bg-sp-surface-lo p-3 font-mono text-sp-12 text-sp-text">
          {details}
        </pre>
        <AlertDialogFooter className="gap-2">
          <AlertDialogCancel ref={denyRef} onClick={() => resolve('denied')}>
            {denyLabel}
          </AlertDialogCancel>
          <AlertDialogAction onClick={() => resolve('approved')}>{approveLabel}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

const PERMISSION_TEXT: Record<ApprovalRequest['permissionClass'], string> = {
  read: 'can read data',
  network: 'can send requests',
  mutation: 'can change data',
  credential: 'can use credentials',
  filesystem: 'can read and write files',
  process: 'can start programs',
  destructive: 'can delete or overwrite data',
};

/** Agent Lab: asks before the agent runs a tool that can change something. */
export function ToolApprovalDialog({
  request,
  onResolve,
}: {
  request: ApprovalRequest;
  onResolve: (decision: ApprovalDecision) => void;
}) {
  return (
    <ApprovalDialog
      title="Allow this tool call?"
      description={
        <>
          <span className="font-mono">{request.toolName}</span>{' '}
          {PERMISSION_TEXT[request.permissionClass]}.
        </>
      }
      details={JSON.stringify(request.arguments, null, 2)}
      approveLabel="Approve tool call"
      denyLabel="Deny tool call"
      onResolve={onResolve}
    />
  );
}
