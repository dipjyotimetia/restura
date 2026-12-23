// Dataset import/export to/from CSV and JSONL. Pure string<->case conversion so
// the editor (and tests) can round-trip a dataset without touching the store.
//
// JSONL: one JSON object per line, each `{ vars, expected?, reference?, turns?, split? }`.
// CSV: a header row; an `expected`/`reference`/`split` column maps to those fields,
// every other column becomes a `vars.<column>` entry. (Multi-turn isn't expressible
// in flat CSV — use JSONL for that.)
import Papa from 'papaparse';
import type { DatasetCase } from '../types';

export type DatasetCaseInput = Omit<DatasetCase, 'id'>;

// --- JSONL -----------------------------------------------------------------

export function casesToJsonl(cases: DatasetCaseInput[]): string {
  return cases.map((c) => JSON.stringify(c)).join('\n');
}

/** A `.json` file (or pasted editor text) holds one array, usually over many lines. */
function jsonArray(text: string): unknown[] | undefined {
  if (!text.trimStart().startsWith('[')) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function casesFromJsonl(text: string): DatasetCaseInput[] {
  const array = jsonArray(text);
  if (array) return array.map(coerceCase);
  const out: DatasetCaseInput[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error(`invalid JSONL line: ${trimmed.slice(0, 60)}`);
    }
    out.push(coerceCase(parsed));
  }
  return out;
}

// --- CSV --------------------------------------------------------------------
// Quoting/parsing delegated to papaparse (same dependency the response-viewer
// CSV path uses, src/lib/shared/csvParser.ts) so there's one CSV implementation.

/** Serialize cases to CSV. `vars` keys across all cases form the var columns. */
export function casesToCsv(cases: DatasetCaseInput[]): string {
  const varKeys = new Set<string>();
  for (const c of cases) for (const k of Object.keys(c.vars ?? {})) varKeys.add(k);
  const cols = [...varKeys, 'expected', 'reference', 'split'];
  const rows = cases.map((c) =>
    cols.map((col) => {
      if (col === 'expected') return c.expected ?? '';
      if (col === 'reference') return c.reference ?? '';
      if (col === 'split') return c.split ?? '';
      return c.vars?.[col] ?? '';
    })
  );
  return Papa.unparse([cols, ...rows]);
}

export function casesFromCsv(text: string): DatasetCaseInput[] {
  // Not trimmed: a leading tab is an empty first cell. `greedy` skips blank lines.
  const parsed = Papa.parse<string[]>(text, { skipEmptyLines: 'greedy' });
  const rows = (parsed.data ?? []).filter((r): r is string[] => Array.isArray(r));
  const header = rows[0];
  if (!header) return [];
  const out: DatasetCaseInput[] = [];
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i]!;
    const vars: Record<string, string> = {};
    let expected: string | undefined;
    let reference: string | undefined;
    let split: DatasetCase['split'];
    header.forEach((col, idx) => {
      const val = row[idx] ?? '';
      if (col === 'expected') expected = val;
      else if (col === 'reference') reference = val;
      else if (col === 'split') split = coerceSplit(val);
      else vars[col] = val;
    });
    out.push({
      vars,
      ...(expected !== undefined && expected !== '' ? { expected } : {}),
      ...(reference !== undefined && reference !== '' ? { reference } : {}),
      ...(split !== undefined ? { split } : {}),
    });
  }
  return out;
}

// --- helpers ----------------------------------------------------------------

/** `train` / `test` (case-insensitive, trimmed); anything else is "untagged". */
export function coerceSplit(v: unknown): DatasetCase['split'] {
  if (typeof v !== 'string') return undefined;
  const norm = v.trim().toLowerCase();
  return norm === 'train' || norm === 'test' ? norm : undefined;
}

/** A hand-written `"expected": 42` is an answer too, kept as text like the vars are. */
function answerText(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  return typeof v === 'string' ? v : JSON.stringify(v);
}

function coerceCase(v: unknown): DatasetCaseInput {
  const obj = (v ?? {}) as Record<string, unknown>;
  const vars: Record<string, string> = {};
  if (obj.vars && typeof obj.vars === 'object') {
    for (const [k, val] of Object.entries(obj.vars as Record<string, unknown>)) {
      vars[k] = typeof val === 'string' ? val : JSON.stringify(val);
    }
  }
  const out: DatasetCaseInput = { vars };
  const expected = answerText(obj.expected);
  if (expected !== undefined) out.expected = expected;
  const reference = answerText(obj.reference);
  if (reference !== undefined) out.reference = reference;
  const split = coerceSplit(obj.split);
  if (split) out.split = split;
  if (Array.isArray(obj.turns)) {
    const turns = obj.turns
      .filter((t): t is { role: string; content: string } => !!t && typeof t === 'object')
      .filter((t) => (t.role === 'user' || t.role === 'assistant') && typeof t.content === 'string')
      .map((t) => ({ role: t.role as 'user' | 'assistant', content: t.content }));
    if (turns.length) out.turns = turns;
  }
  return out;
}
