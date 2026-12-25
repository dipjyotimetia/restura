import { type IterationRow, parseJsonRows, toIterationRow } from '@shared/collection-run/data-rows';
import { withoutBlankEdgeLines } from '@shared/collections/data-file-lines';
import Papa from 'papaparse';

export type { IterationRow };

/** Parse CSV (first row = headers) into iteration rows via papaparse. */
function parseCsv(text: string): IterationRow[] {
  const result = Papa.parse<Record<string, unknown>>(text, {
    header: true,
    skipEmptyLines: true,
  });
  // 'Delimiter' errors are papaparse's auto-detect fallback warning (e.g. a
  // single-column file) — non-fatal; it still parses. Only surface real errors.
  const fatal = result.errors.filter((e) => e.type !== 'Delimiter');
  if (fatal.length > 0) {
    throw new Error(`CSV parse error: ${fatal[0]?.message ?? 'unknown'}`);
  }
  return result.data.map(toIterationRow);
}

/**
 * Parse raw data-file text into iteration rows. `format` is auto-detected from
 * the leading non-whitespace character when omitted (`[` ⇒ JSON, else CSV).
 */
export function parseDataFile(text: string, format?: 'csv' | 'json'): IterationRow[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const kind = format ?? (trimmed.startsWith('[') ? 'json' : 'csv');
  // CSV keeps its edges: an empty first header or last cell of a TSV is a tab.
  return kind === 'json' ? parseJsonRows(trimmed) : parseCsv(withoutBlankEdgeLines(text));
}

/** Read + parse a picked `File`, inferring format from its extension. */
export async function loadDataFile(file: File): Promise<IterationRow[]> {
  const text = await file.text();
  const ext = file.name.toLowerCase().endsWith('.json') ? 'json' : 'csv';
  // Same contract as the CLI's `loadIterationData`: a picked file that holds no
  // rows (blank, `[]`, header-only CSV) is an error, not a silent single iteration.
  const rows = parseDataFile(text.replace(/^﻿/, ''), ext);
  if (rows.length === 0) {
    throw new Error(`Data file has no rows: ${file.name}`);
  }
  return rows;
}
