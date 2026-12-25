/**
 * The rows of a run's data file, one iteration each. `pm.iterationData` gives a
 * script the values as the file has them (a JSON number stays a number);
 * `{{name}}` is text, so substitution reads {@link rowText}.
 */
export type IterationRow = Record<string, unknown>;

/** A data value as `{{name}}` puts it into a request: nested values as JSON, null as nothing. */
export function dataValueText(value: unknown): string {
  if (value === null || value === undefined) return '';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

export function rowText(row: IterationRow): Record<string, string> {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, dataValueText(value)]));
}

/** A parsed record as a row: names without the spaces around them, unnamed columns left out. */
export function toIterationRow(record: Record<string, unknown>): IterationRow {
  return Object.fromEntries(
    Object.entries(record).flatMap(([key, value]) => {
      const name = key.trim();
      return name === '' ? [] : [[name, value]];
    })
  );
}

/** The rows of a JSON data file: an array of objects. */
export function parseJsonRows(text: string): IterationRow[] {
  const parsed: unknown = JSON.parse(text);
  if (!Array.isArray(parsed)) {
    throw new Error('JSON data file must be an array of objects');
  }
  return parsed.map((row: unknown, index) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new Error(`Data row ${index} must be an object`);
    }
    return toIterationRow(row as Record<string, unknown>);
  });
}

/** Header names made unique the way the app's CSV parser does it: `a, a` is `a, a_1`. */
export function uniqueHeaders(headers: readonly string[]): string[] {
  const taken = new Set(headers);
  const seen = new Set<string>();
  return headers.map((header) => {
    let name = header;
    for (let count = 1; seen.has(name) || (name !== header && taken.has(name)); count++) {
      name = `${header}_${count}`;
    }
    seen.add(name);
    return name;
  });
}
