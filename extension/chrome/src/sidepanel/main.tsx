import { capturedProtocolSchema } from '@shared/capture/schema';
import type { CapturedProtocol } from '@shared/capture/types';
import { StrictMode, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { sendToDesktop } from '../lib/bridge-client';
import { exportHar, exportOpenCollection } from '../lib/export-actions';
import { Logo } from '../lib/Logo';
import type { CaptureState } from '../lib/messages';
import { filterExchanges } from '../lib/request-filter';
import { sendToWorker, startCapture, subscribeToCaptureState } from '../lib/runtime';
import { RequestList } from './RequestList';
import '../styles.css';

// Derived from the schema so a new protocol can't silently miss the filter.
const PROTOCOLS: (CapturedProtocol | 'all')[] = ['all', ...capturedProtocolSchema.options];

function App(): React.JSX.Element {
  const [state, setState] = useState<CaptureState | null>(null);
  const [filter, setFilter] = useState('');
  const [hideAssets, setHideAssets] = useState(true);
  const [busy, setBusy] = useState(false);
  const [protocol, setProtocol] = useState<CapturedProtocol | 'all'>('all');
  const [note, setNote] = useState('');
  const [noteError, setNoteError] = useState(false);

  useEffect(() => subscribeToCaptureState(setState), []);

  const session = state?.session ?? null;
  const capturing = state?.capturing ?? false;
  const total = session?.exchanges.length ?? 0;
  const filtered = useMemo(
    () => filterExchanges(session?.exchanges ?? [], { url: filter, protocol, hideAssets }),
    [session, filter, protocol, hideAssets]
  );
  // Export and send act on what the list shows.
  const shown = session && filtered.length > 0 ? { ...session, exchanges: filtered } : null;

  const run = (label: string, fn: () => void | Promise<void>) => async () => {
    try {
      await fn();
      setNote(`${label} ✓`);
      setNoteError(false);
    } catch (err) {
      setNote(err instanceof Error ? err.message : `${label} failed`);
      setNoteError(true);
    }
  };

  const toggle = async (): Promise<void> => {
    setBusy(true);
    setNote('');
    try {
      if (capturing) {
        await sendToWorker({ type: 'capture:stop' });
        return;
      }
      const reason = await startCapture();
      if (reason) throw new Error(`Couldn't capture this page: ${reason}`);
    } catch (err) {
      setNote(err instanceof Error ? err.message : 'The extension did not answer.');
      setNoteError(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rc-panel-body">
      <div className="rc-header">
        <Logo />
        <h1 className="rc-header__title">Restura Capture</h1>
        <span className="rc-header__spacer" />
        {capturing && (
          <span className="rc-rec">
            <span className="rc-rec__dot" />
            REC
          </span>
        )}
      </div>
      <div className="rc-divider" />

      <div className="rc-toolbar">
        <button
          type="button"
          className={capturing ? 'rc-btn rc-btn--danger' : 'rc-btn rc-btn--primary'}
          disabled={busy}
          onClick={() => void toggle()}
        >
          {capturing ? 'Stop capture' : 'Start capture on this tab'}
        </button>
        <button
          type="button"
          className="rc-btn rc-btn--ghost"
          onClick={() => void chrome.runtime.openOptionsPage()}
        >
          Pair desktop
        </button>
      </div>

      <div className="rc-controls">
        <span className="rc-search">
          <span className="rc-search__icon">
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
          </span>
          <input
            className="rc-input"
            aria-label="Filter by URL"
            placeholder="Filter URL…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </span>
        <select
          className="rc-select"
          aria-label="Protocol"
          value={protocol}
          onChange={(e) => setProtocol(e.target.value as CapturedProtocol | 'all')}
        >
          {PROTOCOLS.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      </div>

      <label className="rc-check">
        <input
          type="checkbox"
          checked={hideAssets}
          onChange={(e) => setHideAssets(e.target.checked)}
        />
        Hide page assets (images, scripts, styles)
      </label>

      <div className="rc-toolbar">
        <button
          type="button"
          className="rc-btn rc-btn--ghost"
          disabled={!shown}
          onClick={run('Sent to desktop', async () => {
            if (shown) await sendToDesktop(shown);
          })}
        >
          Send to Desktop
        </button>
        <button
          type="button"
          className="rc-btn rc-btn--ghost"
          disabled={!shown}
          onClick={run('OpenCollection exported', () => {
            if (shown) exportOpenCollection(shown);
          })}
        >
          Export OpenCollection
        </button>
        <button
          type="button"
          className="rc-btn rc-btn--ghost"
          disabled={!shown}
          onClick={run('HAR exported', () => {
            if (shown) exportHar(shown);
          })}
        >
          Export HAR
        </button>
        <button
          type="button"
          className="rc-btn rc-btn--danger"
          disabled={!session}
          onClick={run('Cleared', async () => {
            await sendToWorker({ type: 'capture:clear' });
          })}
        >
          Clear
        </button>
      </div>

      {note && (
        <p
          className={noteError ? 'rc-note rc-note--error' : 'rc-note'}
          role={noteError ? 'alert' : 'status'}
        >
          {note}
        </p>
      )}
      {session?.truncated && (
        <p className="rc-note">
          Some of this capture was too large to keep. A body over 1 MB is cut or left out, then the
          oldest response bodies, then the oldest requests.
        </p>
      )}
      {filtered.length < total && (
        <p className="rc-count">
          Showing {filtered.length} of {total} requests. Export and send use the ones shown.
        </p>
      )}
      <RequestList exchanges={filtered} capturing={capturing} hidden={total - filtered.length} />
    </div>
  );
}

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>
  );
}
