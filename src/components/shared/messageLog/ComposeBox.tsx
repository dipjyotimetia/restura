import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Floater, Kbd } from '@/components/ui/spatial';
import { modLabel } from '@/lib/shared/shortcuts';

interface ComposeFooterProps {
  options: ReactNode;
  /** The verb on the button, e.g. "Send". */
  action: string;
  onAction: () => void;
  disabled: boolean;
  /** Connected: this is now the main action, since Connect has become Disconnect. */
  live: boolean;
  /** A second way to send, before the main button. */
  secondary?: ReactNode;
}

/** The compose box's last row: its options on the left, sending on the right. */
export function ComposeFooter({
  options,
  action,
  onAction,
  disabled,
  live,
  secondary,
}: ComposeFooterProps) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 px-2 py-1.5">
      {options}
      <div className="ml-auto flex items-center gap-2">
        {secondary}
        <Kbd size="xs">{modLabel('↵')}</Kbd>
        <Button
          variant={live ? 'default' : 'outline'}
          size="sm"
          onClick={onAction}
          disabled={disabled}
        >
          {action}
        </Button>
      </div>
    </div>
  );
}

/** What to send next, under the log: saved messages (when open), the editor, the footer. */
export function ComposeBox({
  saved,
  children,
  ...footer
}: ComposeFooterProps & {
  /** A `MessageTemplateList` while it is open. */
  saved?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Floater radius="panel" className="flex h-full flex-col overflow-hidden">
      {saved}
      {children}
      <ComposeFooter {...footer} />
    </Floater>
  );
}

/** The compose box's editor. Ctrl/Cmd+Enter sends. */
export function ComposeTextarea({
  label,
  value,
  onChange,
  onSend,
  placeholder,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  placeholder: string;
  disabled: boolean;
}) {
  return (
    <textarea
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-label={label}
      placeholder={placeholder}
      disabled={disabled}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          onSend();
        }
      }}
      className="block min-h-0 w-full flex-1 resize-none bg-sp-field p-3 font-mono text-sp-12 text-sp-text outline-none placeholder:text-sp-dim focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sp-accent disabled:opacity-50"
    />
  );
}
