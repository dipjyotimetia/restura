import { cn } from '@/lib/shared/utils';
import { MethodChip } from './MethodChip';
import { isKnownProtocol, ProtoChip } from './ProtoChip';

export interface RequestChipProps {
  /** Request type (`http`, `grpc`, `kafka`, …). Unknown types render a neutral "REQ". */
  type: string | undefined;
  /** HTTP method, used when `type` is `http`. Defaults to GET. */
  method?: string | undefined;
  /** Label for an unknown request type. Defaults to "REQ". */
  fallback?: string;
  /** Forwarded to ProtoChip. Defaults to true. */
  icon?: boolean;
  className?: string;
}

/**
 * The one badge for "what kind of request is this" in lists (sidebar tree,
 * history, runner, run reports): the HTTP method for HTTP requests, otherwise
 * the protocol chip — the same ProtoChip the tab bar shows, so a protocol looks
 * identical in the tree and in its tab.
 */
export function RequestChip({ type, method, fallback = 'REQ', icon, className }: RequestChipProps) {
  // A run result knows its protocol but not its method: show the HTTP chip then.
  if (type === 'http' && method) {
    return <MethodChip method={method ?? 'GET'} size="sm" className={cn('shrink-0', className)} />;
  }
  if (type && isKnownProtocol(type)) {
    return (
      <ProtoChip
        protocol={type}
        {...(icon === undefined ? {} : { icon })}
        className={cn('shrink-0', className)}
      />
    );
  }
  // Unknown request types render verbatim in MethodChip's neutral hue.
  return <MethodChip method={fallback} size="sm" className={cn('shrink-0', className)} />;
}
RequestChip.displayName = 'RequestChip';
