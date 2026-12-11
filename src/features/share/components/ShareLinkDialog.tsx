import {
  createShareBundle,
  formatShareUrl,
  SHARE_TTL_VALUES,
  ShareError,
  type ShareTtl,
} from '@shared/share';
import { prepareCollectionForSync } from '@shared/sync/prepare-collection';
import type { Collection } from '@shared/types';
import { Check, Copy, Link2, Lock } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useShallow } from 'zustand/react/shallow';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useShareLinksStore } from '@/store/useShareLinksStore';
import { downloadShareFile, revokeShare, shareApiOrigin, uploadShare } from '../lib/shareClient';

const TTL_LABELS: Record<ShareTtl, string> = { '1d': '1 day', '7d': '7 days', '30d': '30 days' };

type Outcome = { kind: 'link'; url: string; expiresAt: string } | { kind: 'file'; key: string };

interface Props {
  collection: Collection | null;
  onClose: () => void;
}

function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <div className="sp-label">{label}</div>
      <div className="mt-1 flex gap-2">
        <input
          readOnly
          value={value}
          aria-label={label}
          onFocus={(event) => event.currentTarget.select()}
          className="h-9 min-w-0 flex-1 rounded-sp-btn border border-sp-line bg-sp-surface px-3 font-mono text-sp-12 text-sp-text"
        />
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            void navigator.clipboard?.writeText(value).then(
              () => setCopied(true),
              () => toast.error('Could not copy to the clipboard')
            );
          }}
        >
          {copied ? <Check className="mr-1 h-3.5 w-3.5" /> : <Copy className="mr-1 h-3.5 w-3.5" />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </div>
  );
}

/**
 * Consent + result dialog for an encrypted share link (ADR 0047 phase 3).
 * Always redacts (via `createShareBundle` → `prepareCollectionForSync`); there
 * is deliberately no "include secrets" toggle.
 */
export function ShareLinkDialog({ collection, onClose }: Props) {
  const [ttl, setTtl] = useState<ShareTtl>('7d');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const addLink = useShareLinksStore((s) => s.add);
  const removeLink = useShareLinksStore((s) => s.remove);
  const existing = useShareLinksStore(
    useShallow((s) => s.links.filter((link) => link.collectionId === collection?.id))
  );
  const redactedCount = useMemo(
    () => (collection ? prepareCollectionForSync(collection).redactedCount : 0),
    [collection]
  );
  const hasServer = shareApiOrigin() !== null;
  // Bumped on close and whenever the dialog shows another collection: a share
  // still running for the previous one must not put its link or key here,
  // labelled as the collection now shown.
  const runIdRef = useRef(0);
  const collectionId = collection?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset whenever the collection changes
  useEffect(() => {
    runIdRef.current += 1;
    setOutcome(null);
    setError(null);
    setBusy(false);
  }, [collectionId]);

  const close = () => {
    runIdRef.current += 1;
    setOutcome(null);
    setError(null);
    setBusy(false);
    onClose();
  };

  const run = async (target: 'link' | 'file') => {
    if (!collection) return;
    const runId = ++runIdRef.current;
    const isCurrent = () => runIdRef.current === runId;
    setBusy(true);
    setError(null);
    try {
      const bundle = await createShareBundle(collection);
      if (!isCurrent()) return;
      if (target === 'file') {
        downloadShareFile(bundle.envelope, collection.name);
        setOutcome({ kind: 'file', key: bundle.keyFragment });
        return;
      }
      const created = await uploadShare(bundle.envelope, ttl);
      // Recorded even when the dialog moved on, so the link stays revocable
      // from this collection's share list.
      addLink({
        id: created.id,
        origin: created.origin,
        collectionId: collection.id,
        collectionName: collection.name,
        createdAt: new Date().toISOString(),
        expiresAt: created.expiresAt,
        deleteToken: created.deleteToken,
      });
      if (!isCurrent()) return;
      setOutcome({
        kind: 'link',
        url: formatShareUrl({
          origin: created.origin,
          ...(created.api ? { api: created.api } : {}),
          id: created.id,
          key: bundle.keyFragment,
        }),
        expiresAt: created.expiresAt,
      });
    } catch (err) {
      if (!isCurrent()) return;
      setError(err instanceof ShareError ? err.message : 'Could not create the share.');
    } finally {
      if (isCurrent()) setBusy(false);
    }
  };

  const revoke = async (origin: string, id: string, deleteToken: string) => {
    try {
      await revokeShare(origin, id, deleteToken);
      removeLink(origin, id);
      toast.success('Share link revoked');
    } catch (err) {
      toast.error('Could not revoke the link', {
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  return (
    <Dialog open={collection !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent className="max-w-lg">
        <DialogHeader icon={Lock}>
          <DialogTitle>Share “{collection?.name}”</DialogTitle>
          <DialogDescription>End-to-end encrypted. Read this before sharing.</DialogDescription>
        </DialogHeader>

        {outcome?.kind === 'link' ? (
          <div className="space-y-3 text-sp-12 text-sp-muted">
            <CopyField label="Share link" value={outcome.url} />
            <p>
              Expires {new Date(outcome.expiresAt).toLocaleString()}. The key is only in this link;
              it is not stored anywhere, so copy it now. You can revoke the link below.
            </p>
          </div>
        ) : outcome?.kind === 'file' ? (
          <div className="space-y-3 text-sp-12 text-sp-muted">
            <p>The encrypted file was downloaded. It is useless without this key:</p>
            <CopyField label="Decryption key" value={outcome.key} />
            <p>Send the key through a different channel than the file.</p>
          </div>
        ) : (
          <div className="space-y-3 text-sp-12 text-sp-muted">
            <ul className="list-disc space-y-1.5 pl-4">
              <li>
                Uploaded: this collection’s folders, requests and collection variables as one
                OpenCollection file. Environments are not included.
              </li>
              <li>
                Encrypted on this device with a new key. The server stores only ciphertext; the key
                is in the part of the link after <code>#</code>, which browsers never send.
              </li>
              <li>
                <strong className="text-sp-text">Anyone with the link can read it</strong> until it
                expires or you revoke it.
              </li>
              <li>
                <strong className="text-sp-text">
                  {redactedCount} secret{redactedCount === 1 ? '' : 's'} removed.
                </strong>{' '}
                Secrets in auth fields and secret variables are removed. Values in custom headers,
                bodies and scripts are shared as-is — review before sharing.
              </li>
            </ul>
            <fieldset>
              <legend className="sp-label mb-1">Link expires after</legend>
              <div className="flex gap-3">
                {SHARE_TTL_VALUES.map((value) => (
                  <label key={value} className="flex items-center gap-1.5 text-sp-text">
                    <input
                      type="radio"
                      name="share-ttl"
                      value={value}
                      checked={ttl === value}
                      onChange={() => setTtl(value)}
                    />
                    {TTL_LABELS[value]}
                  </label>
                ))}
              </div>
            </fieldset>
            {!hasServer && (
              <p>
                This app has no share server; you can still export an encrypted share file and send
                the key separately.
              </p>
            )}
            {error && (
              <p role="alert" className="text-sp-danger">
                {error}
              </p>
            )}
          </div>
        )}

        {existing.length > 0 && (
          <section className="border-t border-sp-line pt-3">
            <div className="sp-label mb-1">Active links for this collection</div>
            <ul className="space-y-1">
              {existing.map((link) => (
                <li
                  key={`${link.origin}/${link.id}`}
                  className="flex items-center justify-between gap-2 text-sp-12 text-sp-muted"
                >
                  <span className="truncate">
                    {new URL(link.origin).host} · expires{' '}
                    {new Date(link.expiresAt).toLocaleDateString()}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void revoke(link.origin, link.id, link.deleteToken)}
                  >
                    Revoke
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <DialogFooter className="gap-2 sm:gap-0">
          {outcome ? (
            <Button onClick={close}>Done</Button>
          ) : (
            <>
              <Button variant="ghost" onClick={close}>
                Cancel
              </Button>
              <Button variant="outline" disabled={busy} onClick={() => void run('file')}>
                Export encrypted share file
              </Button>
              <Button disabled={busy || !hasServer} onClick={() => void run('link')}>
                <Link2 className="mr-1 h-3.5 w-3.5" />
                Create link
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
