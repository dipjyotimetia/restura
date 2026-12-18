// shared/collection-run/run-diff.ts
/**
 * Explain what changed between two runs of the same collection: which
 * requests started or stopped failing, which assertions flipped, status-code
 * and response-shape changes, slowdowns, and setup differences (environment,
 * iterations) that can explain them. Pure and deterministic, so every surface
 * that shows a run (desktop, web, CLI) can say the same thing.
 */
import type { ResponseEvidence } from './evidence';

export interface DiffableRequest {
  itemId: string;
  itemName: string;
  iteration: number;
  status: 'success' | 'failed' | 'skipped';
  httpStatus?: number;
  durationMs?: number;
  error?: string;
  assertions: Array<{ name: string; passed: boolean; skipped?: boolean }>;
  evidence?: Pick<ResponseEvidence, 'hash' | 'contentType' | 'unavailable'>;
}

export interface DiffableRun {
  scopeName: string;
  startedAt: number;
  durationMs: number;
  outcome: 'completed' | 'aborted' | 'failed';
  iterations: number;
  configuration?: { environmentName?: string; iterations: number };
  requests: DiffableRequest[];
  summary: { total: number; passed: number; failed: number; skipped: number };
}

export type RequestChangeKind =
  | 'newly-failing'
  | 'fixed'
  | 'status-changed'
  | 'body-changed'
  | 'slower'
  | 'added'
  | 'removed';

export interface RequestChange {
  kind: RequestChangeKind;
  itemId: string;
  itemName: string;
  iteration: number;
  /** Which run of this item within the iteration (setNextRequest loops), from 0. */
  visit: number;
  /** One sentence a person can read without the run open. */
  detail: string;
}

export interface RunDiff {
  /** Plain-language summary, most important first. */
  headline: string;
  /** Setup differences that may explain the request changes. */
  setup: string[];
  changes: RequestChange[];
  counts: Record<RequestChangeKind, number>;
  /** Requests compared on both sides with nothing notable. */
  unchanged: number;
}

/** A slowdown counts only past both thresholds: noise on fast requests is not news. */
export const SLOWER_RATIO = 1.5;
export const SLOWER_MIN_MS = 200;

const ORDER: RequestChangeKind[] = [
  'newly-failing',
  'fixed',
  'status-changed',
  'body-changed',
  'slower',
  'added',
  'removed',
];

const slotOf = (r: DiffableRequest) => `${r.itemId}#${r.iteration}`;

interface Visit {
  request: DiffableRequest;
  /** Which run of the item within its iteration: a setNextRequest loop repeats items. */
  visit: number;
  key: string;
}

function visitsOf(requests: DiffableRequest[]): Visit[] {
  const seen = new Map<string, number>();
  return requests.map((request) => {
    const slot = slotOf(request);
    const visit = seen.get(slot) ?? 0;
    seen.set(slot, visit + 1);
    return { request, visit, key: `${slot}#${visit}` };
  });
}

function label(v: Visit, multiIteration: boolean, looped: ReadonlySet<string>): string {
  const r = v.request;
  const parts = [
    ...(multiIteration ? [`iteration ${r.iteration + 1}`] : []),
    ...(looped.has(slotOf(r)) ? [`run ${v.visit + 1}`] : []),
  ];
  return parts.length > 0 ? `${r.itemName} (${parts.join(', ')})` : r.itemName;
}

function flippedAssertions(before: DiffableRequest, after: DiffableRequest): string[] {
  const was = new Map(before.assertions.map((a) => [a.name, a]));
  return after.assertions
    .filter((a) => !a.skipped && !a.passed && was.get(a.name)?.passed === true)
    .map((a) => a.name);
}

function failureReason(r: DiffableRequest, flipped: string[]): string {
  if (flipped.length > 0) {
    const shown = flipped.slice(0, 3).map((name) => `"${name}"`);
    const more = flipped.length > 3 ? ` and ${flipped.length - 3} more` : '';
    return `assertion ${shown.join(', ')}${more} now fails`;
  }
  if (r.error) return r.error.slice(0, 200);
  const failed = r.assertions.filter((a) => !a.skipped && !a.passed).map((a) => `"${a.name}"`);
  return failed.length > 0 ? `assertion ${failed.slice(0, 3).join(', ')} fails` : 'it failed';
}

/** Comparable only when both sides kept a hash of the full redacted body. */
function bodyChanged(before: DiffableRequest, after: DiffableRequest): boolean {
  const a = before.evidence;
  const b = after.evidence;
  if (!a?.hash || !b?.hash || a.unavailable || b.unavailable) return false;
  return a.hash !== b.hash;
}

export function diffCollectionRuns(before: DiffableRun, after: DiffableRun): RunDiff {
  const multi = before.iterations > 1 || after.iterations > 1;
  const beforeVisits = visitsOf(before.requests);
  const afterVisits = visitsOf(after.requests);
  const looped = new Set(
    [...beforeVisits, ...afterVisits].filter((v) => v.visit > 0).map((v) => slotOf(v.request))
  );
  const prior = new Map(beforeVisits.map((v) => [v.key, v.request]));
  const seen = new Set<string>();
  const changes: RequestChange[] = [];
  let unchanged = 0;
  const push = (kind: RequestChangeKind, v: Visit, detail: string) =>
    changes.push({
      kind,
      itemId: v.request.itemId,
      itemName: v.request.itemName,
      iteration: v.request.iteration,
      visit: v.visit,
      detail,
    });

  for (const v of afterVisits) {
    const now = v.request;
    seen.add(v.key);
    const was = prior.get(v.key);
    const name = label(v, multi, looped);
    if (!was) {
      push('added', v, `${name} ran only in the newer run.`);
      continue;
    }
    let notable = false;
    if (was.status !== 'failed' && now.status === 'failed') {
      push(
        'newly-failing',
        v,
        `${name} now fails: ${failureReason(now, flippedAssertions(was, now))}.`
      );
      notable = true;
    } else if (was.status === 'failed' && now.status === 'success') {
      push('fixed', v, `${name} passes again.`);
      notable = true;
    }
    if (
      was.httpStatus !== undefined &&
      now.httpStatus !== undefined &&
      was.httpStatus !== now.httpStatus
    ) {
      push('status-changed', v, `${name} returned ${now.httpStatus} instead of ${was.httpStatus}.`);
      notable = true;
    }
    if (bodyChanged(was, now)) {
      const type =
        was.evidence?.contentType !== now.evidence?.contentType
          ? ` (content type ${was.evidence?.contentType || 'none'} → ${now.evidence?.contentType || 'none'})`
          : '';
      push('body-changed', v, `${name} returned a different response body${type}.`);
      notable = true;
    }
    if (
      was.durationMs !== undefined &&
      now.durationMs !== undefined &&
      now.durationMs - was.durationMs >= SLOWER_MIN_MS &&
      now.durationMs >= was.durationMs * SLOWER_RATIO
    ) {
      push('slower', v, `${name} took ${now.durationMs}ms, up from ${was.durationMs}ms.`);
      notable = true;
    }
    if (!notable) unchanged++;
  }
  for (const v of beforeVisits) {
    if (!seen.has(v.key))
      push('removed', v, `${label(v, multi, looped)} ran only in the older run.`);
  }
  changes.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));

  const counts = Object.fromEntries(ORDER.map((k) => [k, 0])) as Record<RequestChangeKind, number>;
  for (const c of changes) counts[c.kind]++;

  const setup: string[] = [];
  const envBefore = before.configuration?.environmentName;
  const envAfter = after.configuration?.environmentName;
  // Older runs did not record their setup: only compare when both did.
  if (before.configuration && after.configuration && envBefore !== envAfter) {
    setup.push(`Environment changed: ${envBefore ?? 'none'} → ${envAfter ?? 'none'}.`);
  }
  if (before.iterations !== after.iterations) {
    setup.push(`Iterations changed: ${before.iterations} → ${after.iterations}.`);
  }
  if (after.outcome !== 'completed') {
    setup.push(
      `The newer run ${after.outcome === 'aborted' ? 'was stopped' : 'failed'} before it finished.`
    );
  }
  if (before.outcome !== 'completed') {
    setup.push(
      `The older run ${before.outcome === 'aborted' ? 'was stopped' : 'failed'} before it finished.`
    );
  }

  return { headline: headline(before, after, counts), setup, changes, counts, unchanged };
}

function headline(
  before: DiffableRun,
  after: DiffableRun,
  counts: Record<RequestChangeKind, number>
): string {
  const parts: string[] = [];
  const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  if (counts['newly-failing'] > 0)
    parts.push(`${n(counts['newly-failing'], 'request', 'requests')} started failing`);
  if (counts.fixed > 0) parts.push(`${n(counts.fixed, 'request', 'requests')} fixed`);
  if (counts['status-changed'] > 0)
    parts.push(`${n(counts['status-changed'], 'status code', 'status codes')} changed`);
  if (counts['body-changed'] > 0)
    parts.push(`${n(counts['body-changed'], 'response body', 'response bodies')} changed`);
  if (counts.slower > 0) parts.push(`${n(counts.slower, 'request', 'requests')} slower`);
  if (counts.added + counts.removed > 0) {
    parts.push(`${n(counts.added + counts.removed, 'request', 'requests')} added or removed`);
  }
  const passed = `${before.summary.passed}/${before.summary.total} → ${after.summary.passed}/${after.summary.total} passed`;
  if (parts.length === 0) return `No changes in results (${passed}).`;
  return `${parts.join(', ')} (${passed}).`.replace(/^./, (c) => c.toUpperCase());
}
