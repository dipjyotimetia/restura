import { CheckCircle2, CircleDashed, XCircle } from 'lucide-react';
import type { ResponseVariableOutcome, ScriptResult } from '@/types';

interface ResponseTestsPanelProps {
  /** Result of the post-response (test) script for the active tab, if it ran. */
  result: ScriptResult | undefined;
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

/** Pass/fail list for `pm.test(...)` assertions from the most recent send. */
export function ResponseTestsPanel({ result }: ResponseTestsPanelProps) {
  const tests = result?.tests ?? [];
  // The executor also logs each failed assertion as an error ("✗ name: msg");
  // those are already shown inline, so keep only genuine script errors.
  const failureLines = new Set(
    tests.filter((t) => !t.passed).map((t) => `✗ ${t.name}: ${t.error || 'Test failed'}`)
  );
  const errors = (result?.errors ?? []).filter((e) => !failureLines.has(e));

  const outcomes = result?.responseVariables ?? [];

  if (tests.length === 0 && errors.length === 0 && outcomes.length === 0) {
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
      {tests.length > 0 && (
        <p className="text-sp-12 text-sp-muted" aria-live="polite">
          {passed} passed{failed > 0 && `, ${failed} failed`}
          {skipped > 0 && `, ${skipped} skipped`} · {tests.length} total
        </p>
      )}
      {outcomes.length > 0 && <ResponseVariableList outcomes={outcomes} />}
      {errors.length > 0 && (
        <div
          role="alert"
          className="rounded-sp-card border border-danger/40 bg-danger/10 p-3 text-sp-12"
        >
          <p className="font-medium text-danger">Test script error</p>
          {errors.map((err, i) => (
            <p key={i} className="font-mono text-sp-muted whitespace-pre-wrap">
              {err}
            </p>
          ))}
        </div>
      )}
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
