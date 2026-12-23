/**
 * An iteration data file without the blank lines around its table, for the app
 * and the CLI alike. A line of tabs stays: in a TSV it is a row of empty cells,
 * and a leading tab is an empty first cell.
 */
export function withoutBlankEdgeLines(text: string): string {
  const lines = text.split('\n');
  const isRow = (line: string) => /[^ \r]/.test(line);
  return lines
    .slice(Math.max(0, lines.findIndex(isRow)), lines.findLastIndex(isRow) + 1)
    .join('\n')
    .replace(/\r$/, '');
}
