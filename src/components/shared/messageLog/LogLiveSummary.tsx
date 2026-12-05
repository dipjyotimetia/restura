import { useEffect, useRef, useState } from 'react';

/**
 * Polite, throttled summary of a fast message log for screen readers.
 *
 * Fast streams can't put their rows in a live region: a `role="log"` that
 * announces every row floods assistive tech. Logs set `aria-live="off"` on the
 * list and render this instead, which says "12 new events" at most once per
 * `intervalMs`, and only when rows arrived.
 *
 * `count` must only grow while rows arrive (e.g. `appendedVersion`); a drop
 * (the log was cleared) resets the baseline silently. Rows present at mount are
 * not announced.
 */
export function LogLiveSummary({
  count,
  noun,
  intervalMs = 5000,
}: {
  count: number;
  /** Singular noun, e.g. "message" or "event". */
  noun: string;
  intervalMs?: number;
}) {
  const [text, setText] = useState('');
  const countRef = useRef(count);
  const announcedRef = useRef(count);
  countRef.current = count;

  useEffect(() => {
    const id = setInterval(() => {
      const added = countRef.current - announcedRef.current;
      announcedRef.current = countRef.current;
      if (added > 0) setText(`${added.toLocaleString()} new ${noun}${added === 1 ? '' : 's'}`);
    }, intervalMs);
    return () => clearInterval(id);
  }, [noun, intervalMs]);

  return (
    <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">
      {text}
    </span>
  );
}
