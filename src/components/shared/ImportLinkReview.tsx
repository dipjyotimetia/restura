import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ShareFileImport } from '@/features/share/components/ShareImportSources';

/** Review step for a link-sourced import (deep link, share link): nothing downloads until confirmed. */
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
    <section className="rounded-sp-card bg-sp-surface-lo p-4 text-sp-12 text-sp-muted">
      <h2 className="text-sp-13 font-semibold text-sp-text">{title}</h2>
      <p className="mt-1 break-all text-sp-text">{detail}</p>
      <p className="mt-2">{note}</p>
      <Button className="mt-3" onClick={() => void onConfirm()}>
        {action}
      </Button>
    </section>
  );
}

/** The import dialog's URL source: a public HTTPS file, a share link, or a share file. */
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
    <>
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
          className="h-9 min-w-0 flex-1 rounded-sp-btn border border-sp-line bg-sp-field px-3 text-sp-12 text-sp-text focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
        />
        <Button
          variant="outline"
          className="h-9"
          onClick={() => void onFetch(remoteUrl)}
          disabled={!remoteUrl.trim()}
        >
          Fetch preview
        </Button>
      </div>
      <ShareFileImport onYaml={onShareYaml} onError={onError} />
    </>
  );
}
