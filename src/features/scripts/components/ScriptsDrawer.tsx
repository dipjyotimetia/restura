'use client';

import { ChevronDown } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { ResponseTestsPanel, testsTab } from '@/components/shared/ResponseTestsPanel';
import { Segmented } from '@/components/ui/spatial';
import { cn } from '@/lib/shared/utils';
import { useActiveTabField } from '@/store/selectors';
import ScriptsEditor from './ScriptsEditor';

interface ScriptsDrawerProps {
  preRequestScript: string;
  testScript: string;
  onPreRequestScriptChange: (script: string) => void;
  onTestScriptChange: (script: string) => void;
  /** What a run is doing or did, or a help tip. Leave out when there is nothing to say. */
  hint?: ReactNode;
  /** A control beside the hint, e.g. the tab's own Run button. */
  action?: ReactNode;
}

type DrawerView = 'scripts' | 'tests';

/**
 * Pre-request / test scripts and the last run's test results for a tab whose
 * main view is a live session (SSE, MCP), folded into a bar under it. The
 * editor is the shared `ScriptsEditor`; the results are the active tab's
 * `scriptResult` (set by `useRequestRunner`), shown with the same
 * `ResponseTestsPanel` as the HTTP / gRPC response viewer.
 */
export function ScriptsDrawer({
  preRequestScript,
  testScript,
  onPreRequestScriptChange,
  onTestScriptChange,
  hint,
  action,
}: ScriptsDrawerProps) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<DrawerView>('scripts');
  const scriptResult = useActiveTabField((tab) => tab?.scriptResult);
  const tests = scriptResult?.test?.tests ?? [];
  const passed = tests.filter((t) => t.passed && !t.skipped).length;
  const failure = testsTab(scriptResult).badge;
  const hasScripts = preRequestScript.trim() !== '' || testScript.trim() !== '';

  const showTests = () => {
    setView('tests');
    setOpen(true);
  };

  return (
    <div className="shrink-0 border-t border-sp-line">
      <div className="flex items-center gap-2 px-3 h-9">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="inline-flex items-center gap-1.5 text-sp-12 text-sp-muted hover:text-sp-text"
        >
          <ChevronDown size={14} className={cn('transition-transform', !open && '-rotate-90')} />
          Scripts
          {hasScripts && (
            <span
              role="img"
              className="size-1.5 rounded-full bg-current opacity-70"
              aria-label="has script"
            />
          )}
        </button>
        {(failure || passed > 0) && (
          <button
            type="button"
            onClick={showTests}
            className={cn(
              'rounded-sp-chip px-1.5 py-0.5 text-sp-11 hover:bg-sp-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent',
              failure ? 'text-danger' : 'text-success'
            )}
          >
            {failure ?? `${passed} passed`}
          </button>
        )}
        <span className="ml-auto truncate text-sp-12 text-sp-muted">{hint}</span>
        {action}
      </div>
      {open && (
        <div className="max-h-[480px] overflow-auto border-t border-sp-line p-3 space-y-3">
          <Segmented<DrawerView>
            options={[
              { value: 'scripts', label: 'Scripts' },
              { value: 'tests', label: 'Test results' },
            ]}
            value={view}
            onChange={setView}
            size="sm"
            ariaLabel="Scripts or test results"
          />
          {view === 'scripts' ? (
            <ScriptsEditor
              preRequestScript={preRequestScript}
              testScript={testScript}
              onPreRequestScriptChange={onPreRequestScriptChange}
              onTestScriptChange={onTestScriptChange}
            />
          ) : (
            <div className="min-h-[120px]">
              <ResponseTestsPanel
                result={scriptResult?.test}
                preRequest={scriptResult?.preRequest}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
