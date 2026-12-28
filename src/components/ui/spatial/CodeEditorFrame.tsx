import type { ComponentProps } from 'react';
import { cn } from '@/lib/shared/utils';

/**
 * Frame that gives any code surface (textarea, monaco wrapper, syntax-highlighted
 * `<pre>`) the Spatial Depth look: `code` background and mono 12 type.
 */
export const CodeEditorFrame = ({ className, children, ...props }: ComponentProps<'div'>) => {
  return (
    <div
      className={cn(
        'relative rounded-sp-panel border border-sp-line overflow-hidden font-mono text-sp-12 tabular-nums',
        className
      )}
      style={{ background: 'var(--sp-code)' }}
      {...props}
    >
      <div className="flex h-full min-h-[120px]">
        <div className="flex-1 overflow-auto py-2 px-3">{children}</div>
      </div>
    </div>
  );
};
