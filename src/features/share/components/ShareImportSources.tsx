/**
 * Encrypted share file entry in the import dialog (ADR 0047 phase 3). Hands
 * decrypted OpenCollection YAML to the dialog's normal review flow; it never
 * imports anything by itself.
 */
import { openShareResponse } from '@shared/share';
import { Lock } from 'lucide-react';
import { useState } from 'react';

interface Handlers {
  /** Stage the decrypted YAML for review. */
  onYaml: (yaml: string) => Promise<void>;
  onError: (error: unknown) => void;
}

const MAX_SHARE_FILE_BYTES = 2 * 1024 * 1024;

/** Opens an encrypted share file (the no-server share target) with its key. */
export function ShareFileImport({ onYaml, onError }: Handlers) {
  const [file, setFile] = useState<File | null>(null);
  const [key, setKey] = useState('');
  const decrypt = async () => {
    if (!file || !key.trim()) return;
    try {
      if (file.size > MAX_SHARE_FILE_BYTES) throw new Error('Share file is too large.');
      await onYaml(await openShareResponse(await file.text(), key.trim()));
    } catch (error) {
      onError(error);
    }
  };
  return (
    <div className="mt-3 border-t border-sp-line pt-3">
      <div className="sp-label">Encrypted share file</div>
      <div className="mt-2 flex flex-wrap gap-2">
        <input
          type="file"
          accept=".json,application/json"
          aria-label="Encrypted share file"
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          className="min-w-0 flex-1 text-sp-12 text-sp-muted"
        />
        <input
          value={key}
          onChange={(event) => setKey(event.target.value)}
          placeholder="Decryption key"
          aria-label="Share file decryption key"
          autoComplete="off"
          spellCheck={false}
          className="h-9 min-w-0 flex-1 rounded-sp-btn border border-sp-line bg-sp-surface px-3 font-mono text-sp-12 text-sp-text"
        />
        <button
          type="button"
          onClick={() => void decrypt()}
          disabled={!file || !key.trim()}
          className="inline-flex items-center gap-1.5 rounded-sp-btn bg-sp-accent px-3 text-sp-12 font-semibold text-white disabled:opacity-50"
        >
          <Lock size={12} aria-hidden="true" /> Decrypt preview
        </button>
      </div>
    </div>
  );
}
