import type { ReactNode } from 'react';
import { formatCancelElapsed } from '@/components/shared/responsePaneState';
import { Floater } from '@/components/ui/spatial';

export interface ResponseEmptyStateProps {
  message: string;
  /** What the user can do about it, e.g. a button. */
  action?: ReactNode;
}

/**
 * Centered idle-state panel shared by the protocol response viewers
 * (HTTP ResponseViewer, GrpcResponsePanel) so they stay visually identical.
 */
export function ResponseEmptyState({ message, action }: ResponseEmptyStateProps) {
  return (
    <Floater
      radius="panel"
      elevation="float-lg"
      className="h-full flex flex-col items-center justify-center gap-3 px-6 text-center relative z-20"
    >
      <p className="text-sp-13 text-sp-muted">{message}</p>
      {action}
    </Floater>
  );
}

/** The HTTP pane before the first send. The Send button carries the shortcut. */
export function SendPromptState() {
  return <ResponseEmptyState message="Send a request to see the response" />;
}

/** A send was cancelled and there is no earlier response to fall back on. */
export function CancelledResponseState({ elapsedMs }: { elapsedMs: number }) {
  return (
    <div role="status" className="h-full">
      <ResponseEmptyState message={`Request cancelled after ${formatCancelElapsed(elapsedMs)}`} />
    </div>
  );
}

export default ResponseEmptyState;

/** Why a response has no body, by status and method — instead of one flat line. */
export function emptyBodyReason(status: number, method?: string): string {
  if (method?.toUpperCase() === 'HEAD') return 'HEAD responses never carry a body.';
  if (status === 204) return '204 No Content: the request succeeded and there is no body.';
  if (status === 304) return '304 Not Modified: use your cached copy; no body is sent.';
  if (status >= 300 && status < 400) return 'Redirect with no body. Check the Location header.';
  return 'The server returned an empty body. Check Content-Length and the headers.';
}

/** Empty-body state for the Body tab, with a jump to the Headers tab. */
export function EmptyBodyNotice({
  status,
  method,
  onViewHeaders,
}: {
  status: number;
  method?: string | undefined;
  onViewHeaders: () => void;
}) {
  return (
    <div className="flex flex-col items-center justify-center h-full gap-2 px-6 text-center text-sp-dim">
      <p className="text-sp-12 font-mono">No body content returned</p>
      <p className="text-sp-11">{emptyBodyReason(status, method)}</p>
      <button
        type="button"
        onClick={onViewHeaders}
        className="text-sp-11 text-sp-accent hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent rounded-sp-btn px-1"
      >
        View headers
      </button>
    </div>
  );
}
