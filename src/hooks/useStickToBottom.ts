import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from 'react';

/** How close to the bottom (px) still counts as "following the stream". */
const DEFAULT_THRESHOLD = 48;

/**
 * Stick-to-bottom autoscroll for live message logs.
 *
 * While the user is at (or near) the bottom, each new row scrolls the list to
 * the end. Once they scroll up to read something, following stops and
 * `showJump` turns on so the log can render a "Jump to latest" pill — the
 * same behaviour as the HTTP StreamingResponseViewer.
 *
 * Attach `ref` and `onScroll` to the scrolling element; `version` is a
 * monotonically increasing "rows appended so far" number (see
 * `appendedVersion`) and is the trigger for a new-row check. It must NOT be the
 * rendered row count: capped logs hold a constant length once full, so a count
 * would never show that rows keep arriving. `0` means the log was cleared.
 */
export function appendedVersion(rowCount: number, droppedCount: number | undefined): number {
  return rowCount + (droppedCount ?? 0);
}

export function useStickToBottom<T extends HTMLElement = HTMLDivElement>(
  version: number,
  threshold: number = DEFAULT_THRESHOLD
) {
  const atBottomRef = useRef(true);
  // A panel that is hidden and shown again mounts a new element at the top, with
  // no new row to scroll for: go to the end as it is attached. A setter rather
  // than an effect, because the element can mount without this hook rendering.
  const [ref] = useState<RefObject<T | null>>(() => {
    let attached: T | null = null;
    return {
      get current() {
        return attached;
      },
      set current(el) {
        attached = el;
        if (el && atBottomRef.current) el.scrollTop = el.scrollHeight;
      },
    };
  });
  const prevVersionRef = useRef(version);
  const [showJump, setShowJump] = useState(false);

  const onScroll = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= threshold;
    atBottomRef.current = atBottom;
    if (atBottom) setShowJump(false);
  }, [ref, threshold]);

  useLayoutEffect(() => {
    const grew = version > prevVersionRef.current;
    prevVersionRef.current = version;
    const el = ref.current;
    if (!el) return;
    if (atBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      setShowJump(false);
    } else if (grew) {
      setShowJump(true);
    } else if (version === 0) {
      // Log cleared: nothing to jump to, and the next rows should follow.
      atBottomRef.current = true;
      setShowJump(false);
    }
  }, [ref, version]);

  const jumpToLatest = useCallback(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
    atBottomRef.current = true;
    setShowJump(false);
  }, [ref]);

  return { ref, onScroll, showJump, jumpToLatest };
}
