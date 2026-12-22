import { CircleSlash, Zap } from 'lucide-react';
import type { ReactNode } from 'react';
import { formatCancelElapsed } from '@/components/shared/responsePaneState';
import { Floater, Kbd } from '@/components/ui/spatial';
import { isMac } from '@/lib/shared/platform';

export interface ResponseEmptyStateProps {
  icon: ReactNode;
  message: string;
  /** Optional extra row under the message, e.g. a keyboard-shortcut hint. */
  hint?: ReactNode;
}

/**
 * Centered idle-state panel shared by the protocol response viewers
 * (HTTP ResponseViewer, GrpcResponsePanel) so they stay visually identical.
 */
export function ResponseEmptyState({ icon, message, hint }: ResponseEmptyStateProps) {
  return (
    <Floater
      radius="panel"
      elevation="float-lg"
      className="h-full flex flex-col items-center justify-center text-sp-dim relative z-20"
    >
      <div className="flex flex-col items-center gap-3 animate-sp-panel-in">
        <div className="flex items-center justify-center size-10 rounded-full bg-sp-surface-lo border border-sp-line">
          {icon}
        </div>
        <p className="text-sp-12 text-sp-muted">{message}</p>
        {hint}
      </div>
    </Floater>
  );
}

/** The HTTP pane before the first send: what to do, and the shortcut for it. */
export function SendPromptState() {
  return (
    <ResponseEmptyState
      icon={<Zap className="h-4 w-4 text-sp-muted" />}
      message="Send a request to see the response"
      hint={
        <div className="flex flex-col items-center gap-1.5 text-sp-11 text-sp-dim">
          <div className="flex items-center justify-center gap-1.5 pointer-coarse:hidden">
            <Kbd size="sm">{isMac() ? '⌘' : 'Ctrl'}</Kbd>
            <Kbd size="sm">↵</Kbd>
            <span className="font-mono">to send</span>
          </div>
          <span>
            Tip: use <code className="font-mono">{'{{name}}'}</code> to pull in environment
            variables.
          </span>
        </div>
      }
    />
  );
}

/** A send was cancelled and there is no earlier response to fall back on. */
export function CancelledResponseState({ elapsedMs }: { elapsedMs: number }) {
  return (
    <div role="status" className="h-full">
      <ResponseEmptyState
        icon={<CircleSlash className="h-4 w-4 text-warning" />}
        message={`Request cancelled after ${formatCancelElapsed(elapsedMs)}`}
        hint={<span className="text-sp-11 text-sp-dim">Send again to see a response.</span>}
      />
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
