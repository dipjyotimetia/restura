import { FileCheck2, FileDown, FileX2 } from 'lucide-react';
import { useMemo } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import type { RequestErrorInfo } from '@/features/http/lib/classifyRequestError';
import { downloadNotice, SEND_AND_DOWNLOAD_EVENT } from '@/features/http/lib/savedDownload';
import { useVariableStatus } from '@/hooks/useVariableStatus';
import { getElectronAPI } from '@/lib/shared/platform';
import { formatBytes } from '@/lib/shared/utils';
import { findVariableTokens, tokenDisplayStatus } from '@/lib/shared/variableTokens';
import { useConsoleStore } from '@/store/useConsoleStore';
import type { Response } from '@/types';

function openNetworkConsole() {
  const { setActiveTab, setExpanded } = useConsoleStore.getState();
  setActiveTab('network');
  setExpanded(true);
}

/**
 * Body-pane card for a transport-level failure: what happened, what to try, and
 * (when relevant) which `{{vars}}` have no value — the usual cause of a URL that
 * fails to resolve. The raw message is always shown.
 */
export function RequestErrorCard({
  info,
  url,
  canDownload = false,
}: {
  info: RequestErrorInfo;
  url: string;
  /** The open request has "Send and download". */
  canDownload?: boolean;
}) {
  const getVarStatus = useVariableStatus();
  const unresolved = useMemo(
    () => [
      ...new Set(
        findVariableTokens(url)
          .filter((t) => tokenDisplayStatus(t.name, getVarStatus) === 'unresolved')
          .map((t) => t.name)
      ),
    ],
    [url, getVarStatus]
  );
  return (
    <div role="alert" className="h-full overflow-auto p-4 space-y-3">
      <p className="text-sp-13 font-medium text-sp-text">{info.title}</p>
      {info.hint && (
        <p className="text-sp-12 text-sp-muted">
          {info.hint}
          {info.tooLarge && canDownload && ' A download to a file has no limit.'}
        </p>
      )}
      {/* A send refused for this reason already says so in its own message. */}
      {unresolved.length > 0 && !info.raw.startsWith('Unresolved variable') && (
        <p className="text-sp-12 text-sp-dim">
          This request references variables with no value in the active scope:{' '}
          <span className="font-mono text-sp-text">
            {unresolved.map((v) => `{{${v}}}`).join(', ')}
          </span>
          . Check the selected environment.
        </p>
      )}
      <pre className="whitespace-pre-wrap break-words rounded-sp-card border border-sp-line bg-sp-surface p-3 font-mono text-sp-12 text-sp-muted">
        {info.raw}
      </pre>
      <div className="flex flex-wrap gap-2">
        {unresolved.length > 0 && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => window.dispatchEvent(new Event('restura:open-environments'))}
          >
            Open environments
          </Button>
        )}
        {info.tooLarge && (
          <>
            {canDownload && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => window.dispatchEvent(new Event(SEND_AND_DOWNLOAD_EVENT))}
              >
                Send again and download
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                window.dispatchEvent(
                  new CustomEvent('restura:open-settings', { detail: 'requests' })
                )
              }
            >
              Change the limit
            </Button>
          </>
        )}
        <Button variant="outline" size="sm" onClick={openNetworkConsole}>
          Open Network console
        </Button>
      </div>
    </div>
  );
}

const noticeButton =
  'inline-flex h-6 shrink-0 items-center rounded-sp-btn border border-sp-line-strong bg-sp-surface px-2 text-sp-text hover:bg-sp-hover transition-colors';

/** Above a body that is shown cut, unformatted or uncoloured because of its size. */
export function LargeBodyNotice({
  size,
  shown,
  view,
  onShowMore,
  onDownload,
}: {
  size: number;
  /** Characters on screen. */
  shown: number;
  /** `cut`: only the start is shown. `unformatted`: JSON as received. `plain`: no colours. */
  view: 'cut' | 'unformatted' | 'plain';
  /** Show it all (`cut`) or format it (`unformatted`). Absent when the editor could not take it. */
  onShowMore?: (() => void) | undefined;
  onDownload: () => void;
}) {
  const what = {
    cut: `showing only the first ${formatBytes(shown)}; Find and formatting skip the rest.`,
    unformatted: 'shown unformatted to keep the app responsive.',
    plain: 'syntax highlighting is off to keep the app responsive.',
  }[view];
  return (
    <div
      role="status"
      className="flex items-center gap-2 border-b border-sp-line px-3 py-1.5 text-sp-11 text-sp-dim"
    >
      <span className="flex-1">
        Large body ({formatBytes(size)}) — {what}
      </span>
      {onShowMore && (
        <button type="button" onClick={onShowMore} className={noticeButton}>
          {view === 'cut' ? 'Show all' : 'Format anyway'}
        </button>
      )}
      {view === 'cut' && (
        <button type="button" onClick={onDownload} className={noticeButton}>
          Save all to a file
        </button>
      )}
    </div>
  );
}

/** In place of the body when "Send and download" put it in a file. */
export function DownloadedBody({ response }: { response: Response }) {
  const { download } = response;
  if (!download) return null;
  const saved = download.state === 'saved';
  const reveal = async () => {
    const result = await getElectronAPI()?.http.revealDownload({ requestId: download.requestId });
    if (result && !result.ok) toast.error(result.error);
  };
  return (
    <div className="flex h-full overflow-auto p-4 text-center">
      <div className="m-auto flex max-w-full flex-col items-center gap-3">
        {saved ? (
          <FileCheck2 className="h-6 w-6 text-success" aria-hidden="true" />
        ) : (
          <FileX2 className="h-6 w-6 text-sp-dim" aria-hidden="true" />
        )}
        <div className="max-w-full space-y-1">
          <p className="text-sp-13 text-sp-text">{downloadNotice(response)}</p>
          {download.state === 'saved' && (
            <p className="select-text break-all font-mono text-sp-11 text-sp-dim">
              {download.path}
            </p>
          )}
          {download.scriptsSkipped && (
            <p className="text-sp-12 text-sp-muted">
              Test scripts and response variables did not run: they need the body.
            </p>
          )}
        </div>
        {saved && (
          <Button variant="outline" size="sm" onClick={() => void reveal()}>
            Show in folder
          </Button>
        )}
      </div>
    </div>
  );
}

/** In place of a body the panel cannot show as text or an image. */
export function BinaryBody({
  contentType,
  size,
  onDownload,
}: {
  contentType: string;
  size: number;
  onDownload: () => void;
}) {
  return (
    <div className="flex flex-col items-center justify-center h-full gap-3 text-sp-dim">
      <FileDown className="h-6 w-6" />
      <p className="text-sp-12 font-mono text-center">
        Binary response · {contentType || 'unknown type'}
        <br />
        {formatBytes(size)}
      </p>
      <Button variant="outline" size="sm" onClick={onDownload}>
        Download file
      </Button>
    </div>
  );
}

/** Above a response kept on screen after the newer send was cancelled. */
export function CancelledNotice({ elapsed }: { elapsed: string }) {
  return (
    <div
      role="status"
      className="flex items-center gap-2 border-b border-sp-line px-3 py-1.5 text-sp-11 text-warning"
      style={{ background: 'color-mix(in oklch, var(--color-warning) 8%, transparent)' }}
    >
      Cancelled after {elapsed} — showing previous response
    </div>
  );
}
