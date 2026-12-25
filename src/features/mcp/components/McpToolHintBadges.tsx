import { isDestructiveTool } from '@shared/protocol/mcp-tool-descriptor';
import { cn } from '@/lib/shared/utils';
import type { McpToolDescriptor } from '@/types';

/**
 * Behaviour hints from the server. Untrusted: they describe what the server
 * claims, so the tooltip says so and nothing here gates on them for security.
 * Only `destructive` is a badge; the rest is quiet text.
 */
export function McpToolHintBadges({
  tool,
  destructiveOnly = false,
  className,
}: {
  tool: McpToolDescriptor;
  /** Lists show the one hint that calls for care. */
  destructiveOnly?: boolean;
  className?: string;
}) {
  const a = tool.annotations;
  if (!a) return null;
  const hints: string[] = [];
  if (!destructiveOnly) {
    if (a.readOnlyHint === true) hints.push('Read-only');
    if (a.idempotentHint === true) hints.push('Safe to repeat');
    if (a.openWorldHint === true) hints.push('Reaches external systems');
  }
  const destructive = isDestructiveTool(tool);
  if (!destructive && hints.length === 0) return null;
  return (
    <div
      className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 text-sp-11', className)}
      title="According to the server. Not verified."
    >
      {destructive && (
        <span className="rounded-sp-chip bg-danger/15 px-1.5 font-medium text-danger">
          Destructive
        </span>
      )}
      {hints.map((hint) => (
        <span key={hint} className="text-sp-muted">
          {hint}
        </span>
      ))}
    </div>
  );
}
