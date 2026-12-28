import { ChevronDown } from 'lucide-react';
import { DesktopAppLink } from '@/components/shared/DesktopOnlyBadge';
import { ProtocolPicker } from '@/components/shared/ProtocolPicker';
import { Button } from '@/components/ui/button';
import { MethodChip } from '@/components/ui/spatial';
import { ToggleField } from '@/components/ui/spatial/ToggleField';
import { addSampleCollection } from '@/features/collections/lib/addSampleCollection';
import { SAMPLE_COLLECTION_NAME } from '@/features/collections/lib/sampleCollection';
import { ECHO_URLS } from '@/lib/shared/echo-defaults';
import { isElectron, openExternalUrl } from '@/lib/shared/platform';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import type { RequestMode } from '@/types';

/** The request the welcome screen sends: a plain GET to the echo server. */
export const DEMO_REQUEST_URL = `${ECHO_URLS.http}?hello=restura`;

const QUICK_START_URL = 'https://docs.restura.dev/overview/quick-start/';

interface FirstRunWelcomeProps {
  /** Load the sample request into a tab and send it through the real executor. */
  onRunDemo: () => void;
  onNewRequest: (mode: RequestMode) => void;
  onOpenImport: () => void;
  /** Leave the welcome screen without doing anything else. */
  onDismiss: () => void;
}

/**
 * First-run workspace, in place of the blank request tab: one sample request to
 * send, the other ways to start, and the crash-report opt-out, shown before
 * anyone reaches Settings.
 */
export function FirstRunWelcome({
  onRunDemo,
  onNewRequest,
  onOpenImport,
  onDismiss,
}: FirstRunWelcomeProps) {
  const desktop = isElectron();
  const telemetryEnabled = useSettingsStore((s) => s.settings.telemetry?.errorsEnabled ?? true);
  const hasSample = useCollectionStore((s) =>
    s.collections.some((c) => c.name === SAMPLE_COLLECTION_NAME)
  );
  const updateSettings = useSettingsStore((s) => s.updateSettings);

  return (
    <div
      className="@container flex flex-1 flex-col overflow-y-auto"
      data-testid="first-run-welcome"
    >
      <div className="m-auto flex w-full max-w-2xl flex-col gap-10 px-3 py-6">
        <section aria-labelledby="welcome-sample" className="space-y-4">
          <h1 id="welcome-sample" className="text-2xl font-semibold tracking-tight text-sp-text">
            Send a sample request
          </h1>
          <div className="sp-floater flex flex-wrap items-center gap-2 rounded-sp-window p-3">
            <div className="flex h-control-lg min-w-0 flex-1 basis-80 items-center gap-2 px-1 font-mono text-sp-12">
              <MethodChip method="GET" size="sm" />
              <span className="truncate text-sp-text" title={DEMO_REQUEST_URL}>
                {DEMO_REQUEST_URL}
              </span>
            </div>
            <Button variant="cta" size="cta" className="@max-md:w-full" onClick={onRunDemo}>
              Send request
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {!hasSample && (
              <Button
                variant="ghost"
                onClick={() => {
                  void addSampleCollection();
                  onDismiss();
                }}
              >
                Open the sample collection
              </Button>
            )}
            <Button variant="ghost" onClick={onOpenImport}>
              Import a collection
            </Button>
            <ProtocolPicker
              onSelect={onNewRequest}
              trigger={
                <Button variant="ghost">
                  New request
                  <ChevronDown aria-hidden="true" />
                </Button>
              }
            />
            <Button variant="ghost" onClick={onDismiss}>
              Skip to workspace
            </Button>
          </div>
        </section>

        <footer className="space-y-5 px-3 text-sp-12 text-sp-muted">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sp-text">
              <ToggleField
                size="sm"
                checked={telemetryEnabled}
                onChange={(v) => updateSettings({ telemetry: { errorsEnabled: v } })}
                ariaLabel="Send crash and error reports"
              />
              Send crash and error reports
            </div>
            <p className="leading-relaxed">
              They include the error, stack trace,{' '}
              {desktop ? 'app version and system version' : 'app build and browser version'}, never
              your requests, URLs, headers or responses.
              {desktop &&
                " Each launch is also reported with a random install ID, which error reports don't carry."}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <a
              href={QUICK_START_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                // Desktop opens docs in the system browser, not the app window.
                e.preventDefault();
                void openExternalUrl(QUICK_START_URL);
              }}
              className="text-sp-text hover:underline"
            >
              Read the docs
            </a>
            {!desktop && <DesktopAppLink className="text-sp-text" />}
          </div>
        </footer>
      </div>
    </div>
  );
}
