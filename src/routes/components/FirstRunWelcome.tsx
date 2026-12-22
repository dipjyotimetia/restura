import { BookOpen, Download, FolderOpen, Lock, Play, Sparkles } from 'lucide-react';
import { ProtocolButtonList } from '@/components/shared/ProtocolPicker';
import { Button } from '@/components/ui/button';
import { MethodChip } from '@/components/ui/spatial';
import { ToggleField } from '@/components/ui/spatial/ToggleField';
import { addSampleCollection } from '@/features/collections/lib/addSampleCollection';
import { ECHO_URLS } from '@/lib/shared/echo-defaults';
import { isElectron, openExternalUrl } from '@/lib/shared/platform';
import { useSettingsStore } from '@/store/useSettingsStore';
import type { RequestMode } from '@/types';

/** The request the live demo sends — a plain GET to the echo server. */
export const DEMO_REQUEST_URL = `${ECHO_URLS.http}?hello=restura`;

const RELEASES_URL = 'https://github.com/dipjyotimetia/restura/releases/latest';
const QUICK_START_URL = 'https://docs.restura.dev/overview/quick-start/';

const START_CARD =
  'sp-floater flex h-full flex-col gap-1 rounded-sp-panel p-4 text-left transition-colors hover:border-sp-line-strong hover:bg-sp-solid focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent';

interface FirstRunWelcomeProps {
  /** Load the demo request into a tab and send it through the real executor. */
  onRunDemo: () => void;
  onNewRequest: (mode: RequestMode) => void;
  onOpenImport: () => void;
  onTakeTour: () => void;
  /** Leave the welcome screen without doing anything else. */
  onDismiss: () => void;
}

/**
 * First-run workspace for the web app: replaces the blank request tab and the
 * modal tour with one screen that shows Restura working (live demo), offers
 * the three ways to start, and carries the crash-report opt-out the tour's
 * privacy step used to own.
 */
export function FirstRunWelcome({
  onRunDemo,
  onNewRequest,
  onOpenImport,
  onTakeTour,
  onDismiss,
}: FirstRunWelcomeProps) {
  const desktop = isElectron();
  const telemetryEnabled = useSettingsStore((s) => s.settings.telemetry?.errorsEnabled ?? true);
  const updateSettings = useSettingsStore((s) => s.updateSettings);

  return (
    // No pane of its own: panes on the open backdrop, one column, or two
    // where there is width for them so it all fits a short laptop screen. Text straight on the canvas stays neutral; coloured text sits on a pane.
    <div
      className="@container flex flex-1 flex-col overflow-y-auto"
      data-testid="first-run-welcome"
    >
      <div className="m-auto grid w-full max-w-2xl gap-3 px-3 py-6 @xl:px-6 @4xl:max-w-6xl @4xl:grid-cols-[1.15fr_1fr] @4xl:gap-x-8 @4xl:py-4">
        <div className="flex min-w-0 flex-col justify-center gap-3">
          <header className="space-y-2.5 px-1 pb-3 @xl:text-center @4xl:text-left">
            <p className="text-sp-12 text-sp-muted">No account needed</p>
            <h1 className="text-2xl font-semibold tracking-tight text-sp-text @xl:text-[34px] @xl:leading-tight">
              Send your first request in one click.
            </h1>
            <p className="mx-auto max-w-xl text-sp-13 @4xl:mx-0 leading-relaxed text-sp-muted">
              HTTP, GraphQL, gRPC, WebSocket, Socket.IO, SSE and MCP, all from this tab — plus Kafka
              and MQTT in the desktop app. Collections, history and secrets stay on this device.
            </p>
          </header>

          <section aria-label="Live demo" className="sp-floater space-y-2.5 rounded-sp-window p-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex min-w-0 flex-1 basis-80 items-center gap-2 rounded-sp-pill border border-sp-line bg-sp-surface-lo px-3 h-control-lg font-mono text-sp-12">
                <MethodChip method="GET" size="sm" />
                <span className="truncate text-sp-text" title={DEMO_REQUEST_URL}>
                  {DEMO_REQUEST_URL}
                </span>
              </div>
              {/* The page's one primary action: the same CTA as Send. */}
              <Button variant="cta" size="cta" className="@max-md:w-full" onClick={onRunDemo}>
                <Play aria-hidden="true" />
                Run live demo
              </Button>
            </div>
            <p className="px-1 text-sp-12 text-sp-muted">
              A real request to the echo server. Nothing to configure — the response opens in the
              workspace.
            </p>
          </section>
        </div>

        <div className="flex min-w-0 flex-col justify-center gap-3">
          {/* Container query, not viewport: the sidebar and AI panel eat width. */}
          <div className="grid items-start gap-3 @xl:grid-cols-2">
            <button
              type="button"
              onClick={() => {
                addSampleCollection();
                onDismiss();
              }}
              className={START_CARD}
            >
              <Sparkles className="mb-1 size-4 text-sp-muted" aria-hidden="true" />
              <span className="text-sp-13 font-medium text-sp-text">
                Open the sample collection
              </span>
              <span className="text-sp-12 leading-relaxed text-sp-muted">
                Ready-to-run HTTP, GraphQL, gRPC and SSE requests against the echo server.
              </span>
            </button>
            <button type="button" onClick={onOpenImport} className={START_CARD}>
              <FolderOpen className="mb-1 size-4 text-sp-muted" aria-hidden="true" />
              <span className="text-sp-13 font-medium text-sp-text">Bring your collections</span>
              <span className="text-sp-12 leading-relaxed text-sp-muted">
                Import from Postman, Insomnia, OpenAPI or Bruno — or drop a file anywhere.
              </span>
            </button>
          </div>

          <section
            aria-label="Start blank"
            className="sp-floater flex flex-col gap-3 rounded-sp-panel p-4"
          >
            <span className="text-sp-13 font-medium text-sp-text">Or start blank</span>
            <ProtocolButtonList
              onSelect={onNewRequest}
              className="grid grid-cols-2 @lg:grid-cols-3 [&_button]:h-9 [&_button]:w-full [&_button]:justify-start @max-lg:[&_button]:gap-1.5 @max-lg:[&_button]:px-2 @lg:[&_button]:px-3"
            />
          </section>
        </div>

        <footer className="flex flex-col gap-2.5 px-1 pt-3 @4xl:col-span-2 text-sp-12 text-sp-muted">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="flex items-center gap-2">
              <Lock className="h-4 w-4 shrink-0 text-sp-muted" aria-hidden="true" />
              {desktop
                ? 'Stored on this computer. No sign-up, no cloud sync.'
                : 'Stored in this browser. No sign-up, no cloud sync.'}
            </span>
            <span className="flex items-center gap-2">
              Send crash &amp; error reports
              <ToggleField
                size="sm"
                checked={telemetryEnabled}
                onChange={(v) => updateSettings({ telemetry: { errorsEnabled: v } })}
                ariaLabel="Send crash and error reports"
              />
            </span>
          </div>
          <p className="leading-relaxed">
            Reports carry only the error, stack, app version and browser/OS — never your requests,
            URLs, headers or response bodies. Change it anytime in Settings → General → Privacy.
          </p>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <Button variant="ghost" size="sm" className="px-0" onClick={onTakeTour}>
              Take the tour
            </Button>
            <a
              href={QUICK_START_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                // Desktop opens docs in the system browser, not the app window.
                e.preventDefault();
                void openExternalUrl(QUICK_START_URL);
              }}
              className="inline-flex items-center gap-1.5 text-sp-text hover:underline"
            >
              <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
              Read the docs
            </a>
            {!desktop && (
              <a
                href={RELEASES_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-sp-text hover:underline"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                Get the desktop app
              </a>
            )}
            <Button variant="ghost" size="sm" className="ml-auto" onClick={onDismiss}>
              Skip to workspace
            </Button>
          </div>
        </footer>
      </div>
    </div>
  );
}
