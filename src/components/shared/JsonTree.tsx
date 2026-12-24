import { AlertCircle, ChevronRight, Copy } from 'lucide-react';
import {
  createContext,
  type KeyboardEvent,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from 'react';
import { toast } from 'sonner';
import { type JsonPathSegment, jsonPathFor, previewJson } from '@/lib/shared/jsonTreePath';
import { LosslessNumber } from '@/lib/shared/losslessJson';
import { cn } from '@/lib/shared/utils';

/** Children shown per container before a "show more" button. */
const PAGE = 100;
/** Containers deeper than this start collapsed. */
const OPEN_DEPTH = 2;

/** A node to flag (e.g. a GraphQL error `path`), with a reason shown on hover. */
export interface JsonTreeHighlight {
  path: readonly JsonPathSegment[];
  label: string;
}

/** Scroll to + reveal `path`; bump `nonce` to re-trigger for the same path. */
export interface JsonTreeFocus {
  path: readonly JsonPathSegment[];
  nonce: number;
}

interface TreeMarks {
  /** pathKey -> reasons */
  highlighted: Map<string, string[]>;
  /** Ancestors of highlighted nodes start expanded so the flag is visible. */
  highlightAncestors: Set<string>;
  focus: JsonTreeFocus | undefined;
  focusKey: string | undefined;
}

const pathKey = (path: readonly JsonPathSegment[]): string => JSON.stringify(path);

const EMPTY_MARKS: TreeMarks = {
  highlighted: new Map(),
  highlightAncestors: new Set(),
  focus: undefined,
  focusKey: undefined,
};

/**
 * Roving tabindex: the tree is one Tab stop, held by the item last focused
 * (the root until then). Arrow keys move it; see `onItemKeyDown`.
 */
interface RovingFocus {
  activeKey: string;
  setActiveKey: (key: string) => void;
}
const RovingContext = createContext<RovingFocus>({ activeKey: '[]', setActiveKey: () => {} });

const ROOT_KEY = pathKey([]);

/** True when `key` is a strict descendant of `ancestor` (both `pathKey`s). */
function isDescendantKey(key: string, ancestor: string): boolean {
  if (ancestor === ROOT_KEY) return key !== ROOT_KEY;
  return key.startsWith(`${ancestor.slice(0, -1)},`);
}

const COPY_SHORTCUTS = 'c copies the path, Shift+C copies the value';

/**
 * Collapsible JSON viewer with copy-path / copy-value on every node. Follows
 * the WAI-ARIA tree pattern (like CollectionTree): one Tab stop, ↑/↓/Home/End
 * move, → expands or enters, ← collapses or goes to the parent, Enter/Space
 * toggle, and `c` / `Shift+C` copy the focused node's path / value.
 */
export default function JsonTree({
  value,
  highlights,
  focus,
}: {
  value: unknown;
  highlights?: readonly JsonTreeHighlight[];
  focus?: JsonTreeFocus;
}) {
  const marks = useMemo<TreeMarks>(() => {
    if (!highlights?.length && !focus) return EMPTY_MARKS;
    const highlighted = new Map<string, string[]>();
    const highlightAncestors = new Set<string>();
    for (const h of highlights ?? []) {
      const key = pathKey(h.path);
      highlighted.set(key, [...(highlighted.get(key) ?? []), h.label]);
      for (let i = 0; i < h.path.length; i++) highlightAncestors.add(pathKey(h.path.slice(0, i)));
    }
    return {
      highlighted,
      highlightAncestors,
      focus,
      focusKey: focus ? pathKey(focus.path) : undefined,
    };
  }, [highlights, focus]);

  const [activeKey, setActiveKey] = useState(ROOT_KEY);
  // A new document may lack the focused path, leaving no Tab stop: restart at
  // the root whenever the value changes (render-time reset, no extra effect).
  const [rovingValue, setRovingValue] = useState(value);
  if (rovingValue !== value) {
    setRovingValue(value);
    setActiveKey(ROOT_KEY);
  }
  const roving = useMemo(() => ({ activeKey, setActiveKey }), [activeKey]);

  return (
    <RovingContext value={roving}>
      <div
        role="tree"
        aria-label="JSON response"
        title={`Arrow keys move, Enter toggles; ${COPY_SHORTCUTS}`}
        className="h-full overflow-auto p-3 font-mono text-sp-12"
      >
        <JsonNode name={null} value={value} path={[]} depth={0} marks={marks} />
      </div>
    </RovingContext>
  );
}

/** Visible tree items, in document order (collapsed children are not rendered). */
function treeItems(from: HTMLElement): HTMLElement[] {
  const tree = from.closest('[role="tree"]');
  return tree ? Array.from(tree.querySelectorAll<HTMLElement>('[data-tree-item]')) : [];
}

const isContainer = (v: unknown): v is Record<string, unknown> | unknown[] =>
  v !== null && typeof v === 'object' && !(v instanceof LosslessNumber);

function valueClass(v: unknown): string {
  if (typeof v === 'string') return 'text-success';
  if (typeof v === 'number' || v instanceof LosslessNumber) return 'text-sp-accent';
  if (typeof v === 'boolean' || v === null) return 'text-warning';
  return 'text-sp-dim';
}

async function copy(text: string, label: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${label} copied`);
  } catch {
    toast.error(`Failed to copy ${label.toLowerCase()}`);
  }
}

function JsonNode({
  name,
  value,
  path,
  depth,
  marks,
}: {
  name: JsonPathSegment | null;
  value: unknown;
  path: JsonPathSegment[];
  depth: number;
  marks: TreeMarks;
}) {
  const container = isContainer(value);
  const key = pathKey(path);
  const { activeKey, setActiveKey } = useContext(RovingContext);
  const [open, setOpenState] = useState(depth < OPEN_DEPTH || marks.highlightAncestors.has(key));
  const [shown, setShown] = useState(PAGE);
  const itemRef = useRef<HTMLDivElement>(null);
  const setOpen = (next: boolean) => {
    setOpenState(next);
    // Collapsing hides the Tab stop if it sat inside: take it over.
    if (!next && isDescendantKey(activeKey, key)) setActiveKey(key);
  };
  const copyPath = () => void copy(jsonPathFor(path), 'Path');
  const copyValue = () =>
    void copy(typeof value === 'string' ? value : JSON.stringify(value, null, 2), 'Value');
  const entries: Array<[JsonPathSegment, unknown]> = container
    ? Array.isArray(value)
      ? value.map((v, i) => [i, v])
      : Object.entries(value)
    : [];
  const reasons = marks.highlighted.get(key);
  const isFocused = marks.focusKey === key;

  // Jump-to: every ancestor on the focus path expands (and pages far enough
  // to render the next step); the target itself scrolls into view.
  const { focus } = marks;
  const revealFocus = useEffectEvent(() => {
    if (!focus) return;
    if (isFocused) {
      itemRef.current?.scrollIntoView?.({ block: 'center' });
      itemRef.current?.focus({ preventScroll: true });
      return;
    }
    if (!container || focus.path.length <= path.length) return;
    if (pathKey(focus.path.slice(0, path.length)) !== key) return;
    const next = focus.path[path.length];
    const index = entries.findIndex(([k]) => k === next);
    if (index < 0) return;
    setOpenState(true);
    setShown((s) => Math.max(s, index + 1));
  });
  // Keyed on the nonce only: re-runs per focus request, not per render.
  const focusNonce = focus?.nonce;
  useEffect(() => {
    if (focusNonce !== undefined) revealFocus();
  }, [focusNonce]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Only the focused item handles keys (they bubble through its ancestors).
    if (e.target !== e.currentTarget) return;
    const items = treeItems(e.currentTarget);
    const idx = items.indexOf(e.currentTarget);
    const focusItem = (i: number) => items[Math.max(0, Math.min(items.length - 1, i))]?.focus();
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        focusItem(idx + 1);
        break;
      case 'ArrowUp':
        e.preventDefault();
        focusItem(idx - 1);
        break;
      case 'Home':
        e.preventDefault();
        focusItem(0);
        break;
      case 'End':
        e.preventDefault();
        focusItem(items.length - 1);
        break;
      case 'ArrowRight':
        if (!container) break;
        e.preventDefault();
        if (!open) setOpen(true);
        else if (entries.length > 0) focusItem(idx + 1);
        break;
      case 'ArrowLeft':
        e.preventDefault();
        if (container && open) setOpen(false);
        else e.currentTarget.parentElement?.closest<HTMLElement>('[data-tree-item]')?.focus();
        break;
      case 'Enter':
      case ' ':
        if (!container) break;
        e.preventDefault();
        setOpen(!open);
        break;
      case 'c':
      case 'C':
        if (e.metaKey || e.ctrlKey || e.altKey) break;
        e.preventDefault();
        if (e.shiftKey || e.key === 'C') copyValue();
        else copyPath();
        break;
    }
  };

  const label =
    name === null ? null : (
      <span className="text-sp-muted">
        {typeof name === 'number' ? name : JSON.stringify(name)}:{' '}
      </span>
    );

  return (
    <div
      ref={itemRef}
      role="treeitem"
      aria-level={depth + 1}
      aria-expanded={container ? open : undefined}
      data-tree-item
      tabIndex={activeKey === key ? 0 : -1}
      onFocus={(e) => {
        if (e.target === e.currentTarget) setActiveKey(key);
      }}
      onKeyDown={onKeyDown}
      className="group/item rounded-sp-btn focus:outline-none [&:focus-visible>[data-row]]:ring-2 [&:focus-visible>[data-row]]:ring-sp-accent [&:focus>[data-row]_[data-actions]]:opacity-100"
    >
      <div
        data-row
        data-highlighted={reasons ? 'true' : undefined}
        className={cn(
          'group flex items-center gap-1 rounded-sp-btn px-1 hover:bg-sp-hover',
          reasons && 'bg-destructive/10',
          isFocused && 'ring-1 ring-destructive/60'
        )}
      >
        {container ? (
          <button
            type="button"
            tabIndex={-1}
            onClick={() => setOpen(!open)}
            aria-label={open ? 'Collapse' : 'Expand'}
            className="inline-flex size-4 shrink-0 items-center justify-center rounded-sp-chip text-sp-dim hover:text-sp-text focus:outline-none"
          >
            <ChevronRight className={cn('h-3 w-3 transition-transform', open && 'rotate-90')} />
          </button>
        ) : (
          <span className="size-4 shrink-0" aria-hidden="true" />
        )}
        <span className="min-w-0 truncate">
          {label}
          <span className={valueClass(value)}>
            {container && open ? (Array.isArray(value) ? '[' : '{') : previewJson(value)}
          </span>
        </span>
        {reasons && (
          <span
            role="img"
            title={reasons.join('\n')}
            aria-label={`Error: ${reasons.join('; ')}`}
            className="inline-flex shrink-0 text-destructive"
          >
            <AlertCircle className="h-3 w-3" />
          </span>
        )}
        {/* Out of the Tab order: the focused item copies with c / Shift+C. */}
        <span
          data-actions
          className="ml-auto flex shrink-0 gap-1 opacity-0 pointer-coarse:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100"
        >
          <button
            type="button"
            tabIndex={-1}
            onClick={copyPath}
            title="Copy path (c)"
            className="rounded-sp-chip px-1 text-sp-11 text-sp-dim hover:text-sp-text hover:bg-sp-line-strong focus:outline-none"
          >
            Copy path
          </button>
          <button
            type="button"
            tabIndex={-1}
            onClick={copyValue}
            aria-label="Copy value"
            title="Copy value (Shift+C)"
            className="inline-flex items-center rounded-sp-chip px-1 text-sp-dim hover:text-sp-text hover:bg-sp-line-strong focus:outline-none"
          >
            <Copy className="h-3 w-3" />
          </button>
        </span>
      </div>
      {container && open && (
        <div role="group" className="ml-3 border-l border-sp-line pl-2">
          {entries.slice(0, shown).map(([childKey, child]) => (
            <JsonNode
              key={childKey}
              name={childKey}
              value={child}
              path={[...path, childKey]}
              depth={depth + 1}
              marks={marks}
            />
          ))}
          {entries.length > shown && (
            <button
              type="button"
              onClick={() => setShown(shown + PAGE)}
              className="ml-5 my-0.5 rounded-sp-btn px-1 text-sp-11 text-sp-accent hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
            >
              Show {Math.min(PAGE, entries.length - shown)} more of {entries.length - shown}
            </button>
          )}
          <span className="text-sp-dim">{Array.isArray(value) ? ']' : '}'}</span>
        </div>
      )}
    </div>
  );
}
