/**
 * CSV parsing for the response viewer's Table view (detection lives in
 * `csvDetect`).
 */
import Papa from 'papaparse';

export { isCsvResponse, looksLikeCsv } from './csvDetect';

export interface ParsedCsv {
  headers: string[];
  rows: string[][];
  /** True when rows were capped (very large CSV) — the viewer notes this. */
  truncated: boolean;
  totalRows: number;
}

/** Hard cap so a multi-MB CSV can't materialise an unbounded array in memory. */
const MAX_ROWS = 5000;

export function parseCsv(body: string): ParsedCsv {
  // Blank lines only: a leading tab is an empty first cell, not padding.
  const text = body.replace(/^\uFEFF?(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g, '');
  const result = Papa.parse<string[]>(text, {
    skipEmptyLines: 'greedy',
    // Tab/semicolon/pipe are auto-detected by Papa when delimiter is empty.
    delimiter: '',
  });

  const data = (result.data ?? []).filter((row) => Array.isArray(row));
  const totalRows = Math.max(0, data.length - 1);
  const headers = (data[0] as string[] | undefined) ?? [];
  const bodyRows = data.slice(1, 1 + MAX_ROWS) as string[][];

  return {
    headers,
    rows: bodyRows,
    truncated: totalRows > MAX_ROWS,
    totalRows,
  };
}
