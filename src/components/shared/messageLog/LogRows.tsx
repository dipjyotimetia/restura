import { type ComponentType, memo, type ReactElement, useRef } from 'react';

/** Rows per chunk. Small enough that one chunk is cheap, large enough that a full log is ~20 of them. */
export const LOG_CHUNK_SIZE = 50;

interface LogItem {
  id: string;
}

export interface LogRowProps<T> {
  item: T;
  selected: boolean;
  onSelect: (id: string) => void;
}

interface LogRowsProps<T extends LogItem> {
  items: readonly T[];
  /** Row component. Pass a `memo` component defined at module level, never an inline one. */
  Row: ComponentType<LogRowProps<T>>;
  /** Typical row height in px, used to size chunks that have not been drawn yet. */
  rowHeight: number;
  selectedId?: string | null;
  /** Must be identity-stable (a state setter or a `useCallback`). */
  onSelect?: (id: string) => void;
  /** Element wrapping each chunk: `ul` when `Row` renders `li`. */
  as?: 'div' | 'ul';
  className?: string;
}

const noop = () => undefined;

function LogChunkInner<T extends LogItem>({
  isLast,
  items,
  Row,
  rowHeight,
  selectedId,
  onSelect = noop,
  as: Tag = 'div',
  className,
}: LogRowsProps<T> & { isLast: boolean }) {
  return (
    <Tag
      data-log-chunk
      className={className}
      style={{
        // The newest chunk is on screen while following. Never skip it: a new one
        // would be blank for a frame before the browser notices it is visible.
        contentVisibility: isLast ? 'visible' : 'auto',
        containIntrinsicHeight: `auto ${items.length * rowHeight}px`,
      }}
    >
      {items.map((item) => (
        <Row key={item.id} item={item} selected={item.id === selectedId} onSelect={onSelect} />
      ))}
    </Tag>
  );
}

function sameItems(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

const LogChunk = memo(
  LogChunkInner,
  (a, b) =>
    sameItems(a.items, b.items) &&
    a.isLast === b.isLast &&
    a.selectedId === b.selectedId &&
    a.Row === b.Row &&
    a.onSelect === b.onSelect &&
    a.rowHeight === b.rowHeight &&
    a.className === b.className
) as typeof LogChunkInner;

/**
 * Rows of a capped live log, drawn in chunks.
 *
 * A busy stream appends (and, once capped, evicts) rows ten times a second.
 * Rendering the whole log each time re-ran up to 1,000 rows. Here only the
 * chunks whose items changed re-render, normally the first and the last, and
 * the browser skips layout and paint of off-screen chunks as a unit. Every row
 * stays in the DOM, so find-in-page, screen readers, text selection and rows of
 * varying height keep working without measuring anything.
 */
export function LogRows<T extends LogItem>({
  items,
  selectedId = null,
  ...rest
}: LogRowsProps<T>): ReactElement {
  // Running index of items[0], so a row keeps its chunk while older rows are
  // evicted in front of it. Render-time ref bookkeeping: repeating it with the
  // same items changes nothing, and any value yields a correct (if less
  // reusable) grouping.
  const position = useRef<{ items: readonly T[]; base: number }>({ items: [], base: 0 });
  const previous = position.current;
  if (previous.items !== items) {
    const first = items[0];
    const evicted = first ? previous.items.findIndex((item) => item.id === first.id) : -1;
    position.current = { items, base: evicted > 0 ? previous.base + evicted : previous.base };
  }
  const { base } = position.current;

  const chunks: ReactElement[] = [];
  for (let start = 0; start < items.length; ) {
    const key = Math.floor((base + start) / LOG_CHUNK_SIZE);
    const end = Math.min(items.length, (key + 1) * LOG_CHUNK_SIZE - base);
    const chunk = items.slice(start, end);
    chunks.push(
      <LogChunk
        key={key}
        isLast={end === items.length}
        items={chunk}
        selectedId={chunk.some((item) => item.id === selectedId) ? selectedId : null}
        {...rest}
      />
    );
    start = end;
  }
  return <>{chunks}</>;
}
