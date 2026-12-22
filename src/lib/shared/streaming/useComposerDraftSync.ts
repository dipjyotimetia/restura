import { useEffect, useEffectEvent, useRef } from 'react';

/**
 * Keep a panel's composer state in sync with the in-memory draft map
 * (`composerDrafts.ts`) for the WebSocket / Socket.IO panels (#1209):
 *
 *  - On a connection switch the composer shows that connection's stored
 *    draft (written by an opened collection item, or mirrored earlier). A
 *    connection without one gets `defaults`, which are stored right away, so
 *    the composer never shows another connection's text and Save to
 *    Collection always captures what is on screen.
 *  - Edits are mirrored back with `save`. The first commit after a switch is
 *    skipped: its state still belongs to the previous connection and must not
 *    be written under the new id.
 */
export function useComposerDraftSync<T>(
  connectionId: string | null,
  current: T,
  load: (connectionId: string | null) => T | undefined,
  save: (connectionId: string, draft: T) => void,
  apply: (draft: T) => void,
  defaults: T
): void {
  // The connection and draft text last mirrored (or skipped as the first commit
  // after a switch).
  const mirrored = useRef<{ connectionId: string; key: string } | null>(null);
  const key = JSON.stringify(current);

  const showDraft = useEffectEvent((id: string) => {
    const stored = load(id);
    const draft = stored ?? defaults;
    if (!stored) save(id, draft);
    apply(draft);
  });
  const mirrorDraft = useEffectEvent((id: string) => save(id, current));

  useEffect(() => {
    if (connectionId) showDraft(connectionId);
  }, [connectionId]);

  useEffect(() => {
    if (!connectionId) return;
    const last = mirrored.current;
    mirrored.current = { connectionId, key };
    if (last?.connectionId !== connectionId || last.key === key) return;
    mirrorDraft(connectionId);
  }, [connectionId, key]);
}
