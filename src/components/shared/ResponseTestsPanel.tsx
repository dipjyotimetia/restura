import { CheckCircle2, CircleDashed, XCircle } from 'lucide-react';
import { cn } from '@/lib/shared/utils';
import type { ResponseVariableOutcome, ScriptResult } from '@/types';

interface ResponseTestsPanelProps {
  /** Result of the post-response (test) script for the active tab, if it ran. */
  result: ScriptResult | undefined;
  /** Result of the pre-request script, if one ran: its errors and logs are listed too. */
  preRequest?: ScriptResult | undefined;
}

/**
 * Errors of a phase that `pm.test` rows don't already show: the executor also
 * records each failed assertion as an error ("✗ name: msg").
 */
function scriptErrors(result: ScriptResult | undefined): string[] {
  const failureLines = new Set(
    (result?.tests ?? [])
      .filter((t) => !t.passed)
      .map((t) => `✗ ${t.name}: ${t.error || 'Test failed'}`)
  );
  return (result?.errors ?? []).filter((e) => !failureLines.has(e));
}

type SendScripts = { preRequest?: ScriptResult; test?: ScriptResult } | null | undefined;

/** Whether the pre-request or the test script itself failed, not just an assertion. */
export function scriptsFailed(scripts: SendScripts): boolean {
  return scriptErrors(scripts?.preRequest).length + scriptErrors(scripts?.test).length > 0;
}

/** Whether a script or one of its tests failed. */
export function testsFailed(scripts: SendScripts): boolean {
  return (
    scriptsFailed(scripts) || (scripts?.test?.tests ?? []).some((t) => !t.passed && !t.skipped)
  );
}

/** The Tests tab's badge: "Error" when either script failed, else passed/total. */
export function testsBadge(scripts: SendScripts): string | undefined {
  const failed = scriptsFailed(scripts);
  const tests = scripts?.test?.tests ?? [];
  const count = `${tests.filter((t) => t.passed).length}/${tests.length}`;
  if (failed) return tests.length > 0 ? `${count} · Error` : 'Error';
  return tests.length > 0 ? count : undefined;
}

function ScriptErrorCard({ title, errors }: { title: string; errors: string[] }) {
  if (errors.length === 0) return null;
  return (
    <div
      role="alert"
      className="rounded-sp-card border border-danger/40 bg-danger/10 p-3 text-sp-12"
    >
      <p className="font-medium text-danger">{title}</p>
      {[...new Set(errors)].map((err) => (
        <p key={err} className="font-mono text-sp-muted whitespace-pre-wrap break-words">
          {err}
        </p>
      ))}
    </div>
  );
}

function ScriptLogList({ title, logs }: { title: string; logs: ScriptResult['logs'] }) {
  if (logs.length === 0) return null;
  return (
    <section aria-label={title} className="space-y-1">
      <p className="text-sp-12 text-sp-muted">{title}</p>
      <ul className="space-y-0.5 px-2">
        {logs.map((log, i) => (
          <li
            key={i}
            className={cn(
              'font-mono text-sp-12 whitespace-pre-wrap break-words',
              log.type === 'warn' ? 'text-warning' : 'text-sp-text'
            )}
          >
            {log.message}
          </li>
        ))}
      </ul>
    </section>
  );
}

const KEPT_IN: Record<ResponseVariableOutcome['scope'], string> = {
  runtime: 'kept for this session',
  request: 'for this test script only',
  environment: 'environment variable',
  collection: 'collection variable',
};

/** Which response variables were set, by name: the values are often credentials. */
function ResponseVariableList({ outcomes }: { outcomes: ResponseVariableOutcome[] }) {
  return (
    <section aria-label="Response variables" className="space-y-1">
      <p className="text-sp-12 text-sp-muted">Response variables</p>
      <ul className="space-y-1">
        {outcomes.map((o) => (
          <li key={o.id} className="flex items-start gap-2 px-2 py-1 text-sp-12">
            {o.set ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-label="Set" />
            ) : (
              <XCircle className="h-4 w-4 shrink-0 text-danger" aria-label="Not set" />
            )}
            <span className="min-w-0 break-words">
              <span className="font-mono text-sp-text">{o.name}</span>{' '}
              <span className="text-sp-muted">
                {o.set ? KEPT_IN[o.scope] : `not set: ${o.error ?? 'no value'}`}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * What the scripts of the most recent send did: `pm.test(...)` results, and the
 * errors of both phases. A failed pre-request script does not stop the send, so
 * this is where it shows.
 */
export function ResponseTestsPanel({ result, preRequest }: ResponseTestsPanelProps) {
  const tests = result?.tests ?? [];
  const errors = scriptErrors(result);
  const preErrors = scriptErrors(preRequest);
  // Errors are logged as well; the card above already shows them.
  const preLogs = (preRequest?.logs ?? []).filter((log) => log.type !== 'error');
  const outcomes = result?.responseVariables ?? [];

  if (
    tests.length === 0 &&
    errors.length + preErrors.length + preLogs.length === 0 &&
    outcomes.length === 0
  ) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-1 text-center px-6">
        <p className="text-sp-12 text-sp-text">No tests ran for this response</p>
        <p className="text-sp-12 text-sp-dim">
          Add assertions in the request's Scripts tab, e.g.{' '}
          <code className="font-mono">pm.test('status is 200', …)</code>
        </p>
      </div>
    );
  }

  // A `pm.test(name)` with no callback is skipped (Postman): neither passed nor failed.
  const skipped = tests.filter((t) => t.skipped).length;
  const passed = tests.filter((t) => t.passed && !t.skipped).length;
  const failed = tests.length - passed - skipped;

  return (
    <div className="h-full overflow-auto p-3 space-y-3">
      <ScriptErrorCard title="Pre-request script error" errors={preErrors} />
      <ScriptLogList title="Pre-request script logs" logs={preLogs} />
      {tests.length > 0 && (
        <p className="text-sp-12 text-sp-muted" aria-live="polite">
          {passed} passed{failed > 0 && `, ${failed} failed`}
          {skipped > 0 && `, ${skipped} skipped`} · {tests.length} total
        </p>
      )}
      {outcomes.length > 0 && <ResponseVariableList outcomes={outcomes} />}
      <ScriptErrorCard title="Test script error" errors={errors} />
      <ul className="space-y-1">
        {tests.map((t, i) => (
          <li
            key={i}
            className="flex items-start gap-2 rounded-sp-btn px-2 py-1.5 hover:bg-sp-hover"
          >
            {t.skipped ? (
              <CircleDashed className="h-4 w-4 shrink-0 mt-px text-sp-dim" aria-label="Skipped" />
            ) : t.passed ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-px text-success" aria-label="Passed" />
            ) : (
              <XCircle className="h-4 w-4 shrink-0 mt-px text-danger" aria-label="Failed" />
            )}
            <div className="min-w-0">
              <p className="text-sp-12 text-sp-text break-words">
                {t.name}
                {t.skipped && <span className="ml-2 text-sp-dim">skipped</span>}
              </p>
              {!t.passed && t.error && (
                <p className="text-sp-12 font-mono text-sp-muted break-words">{t.error}</p>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
