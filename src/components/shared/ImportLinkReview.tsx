import { Link } from 'lucide-react';
import { useState } from 'react';
import { ShareFileImport } from '@/features/share/components/ShareImportSources';

/** Review card for a link-sourced import (deep link, share link): nothing downloads until confirmed. */
export function ImportLinkReview({
  title,
  detail,
  note,
  action,
  onConfirm,
}: {
  title: string;
  detail: string;
  note: string;
  action: string;
  onConfirm: () => Promise<void>;
}) {
  return (
    <section className="rounded-sp-btn border border-sp-line bg-sp-surface-lo p-4">
      <div className="sp-label">{title}</div>
      <p className="mt-1 break-all text-sp-12 text-sp-muted">{detail}</p>
      <p className="mt-2 text-sp-12 text-sp-muted">{note}</p>
      <button
        type="button"
        onClick={() => void onConfirm()}
        className="mt-3 rounded-sp-btn bg-sp-accent px-3 py-2 text-sp-12 font-semibold text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
      >
        {action}
      </button>
    </section>
  );
}

/** The import dialog's URL source: a public HTTPS artifact, a share link, or a share file. */
export function ImportRemoteUrlPanel({
  onFetch,
  onShareYaml,
  onError,
}: {
  onFetch: (url: string) => Promise<void>;
  onShareYaml: (yaml: string) => Promise<void>;
  onError: (error: unknown) => void;
}) {
  const [remoteUrl, setRemoteUrl] = useState('');
  return (
    <div className="rounded-sp-panel border border-sp-line bg-sp-surface-lo p-4">
      <label htmlFor="remote-import-url" className="sp-label">
        HTTPS URL
      </label>
      <div className="mt-2 flex gap-2">
        <input
          id="remote-import-url"
          value={remoteUrl}
          onChange={(event) => setRemoteUrl(event.target.value)}
          placeholder="https://example.com/collection.json"
          inputMode="url"
          className="h-9 min-w-0 flex-1 rounded-sp-btn border border-sp-line bg-sp-surface px-3 text-sp-12 text-sp-text focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
        />
        <button
          type="button"
          onClick={() => void onFetch(remoteUrl)}
          disabled={!remoteUrl.trim()}
          className="inline-flex items-center gap-1.5 rounded-sp-btn bg-sp-accent px-3 text-sp-12 font-semibold text-white disabled:opacity-50"
        >
          <Link size={12} aria-hidden="true" /> Fetch preview
        </button>
      </div>
      <p className="mt-2 text-sp-12 text-sp-muted">
        Only public, credential-free HTTPS text artifacts are fetched. The result is parsed for
        review before any data is saved. Restura share links are decrypted on this device; their key
        is never sent.
      </p>
      <ShareFileImport onYaml={onShareYaml} onError={onError} />
    </div>
  );
}
