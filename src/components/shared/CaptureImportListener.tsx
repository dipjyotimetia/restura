/**
 * Listens for capture sessions pushed from the Restura browser extension over
 * the desktop loopback bridge (`window.electron.capture.onReceived`). Each
 * arrival is an OpenCollection document; we NEVER import silently — the user
 * must confirm, because any local process holding the bridge token could push a
 * document (see ADR 0024). Desktop-only; renders nothing until a doc arrives.
 */
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { importOpenCollection } from '@/features/collections/lib/importers/opencollection';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { getElectronAPI } from '@/lib/shared/platform';
import { useCollectionStore } from '@/store/useCollectionStore';

interface PendingImport {
  doc: unknown;
  itemCount: number;
}

export function CaptureImportListener() {
  const addCollection = useCollectionStore((s) => s.addCollection);
  // The bridge has already confirmed each arrival to the extension, so a second
  // one waits its turn instead of replacing the first.
  const [queue, setQueue] = useState<PendingImport[]>([]);
  const pending = queue[0] ?? null;
  // By identity: confirming closes the dialog too, which would drop the next one.
  const dismiss = (done: PendingImport | null) =>
    setQueue((waiting) => waiting.filter((entry) => entry !== done));

  useEffect(() => {
    if (!hasCapability('capture.desktopBridge')) return;
    const api = getElectronAPI();
    if (!api?.capture) return;

    const dispose = api.capture.onReceived((doc) => {
      const items = (doc as { items?: unknown[] })?.items;
      const itemCount = Array.isArray(items) ? items.length : 0;
      setQueue((waiting) => [...waiting, { doc, itemCount }]);
    });
    // A mocked/older bridge may not return the disposer promised by the
    // current preload contract. Never return a non-function from an effect —
    // React treats it as a cleanup callback and throws during unmount.
    return typeof dispose === 'function' ? dispose : undefined;
  }, []);

  const confirmImport = () => {
    if (!pending) return;
    try {
      const result = importOpenCollection(pending.doc);
      addCollection(result.collection);
      toast.success('Captured collection imported', {
        description: `${result.collection.name} — ${pending.itemCount} request(s).`,
      });
    } catch (err) {
      toast.error('Could not import captured collection', {
        description: err instanceof Error ? err.message : 'Invalid capture payload.',
      });
    } finally {
      dismiss(pending);
    }
  };

  return (
    <ConfirmDialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) dismiss(pending);
      }}
      title="Import captured session?"
      description={`The Restura capture extension sent a session with ${pending?.itemCount ?? 0} request(s). Import it as a new collection?`}
      confirmText="Import"
      cancelText="Discard"
      onConfirm={confirmImport}
    />
  );
}
