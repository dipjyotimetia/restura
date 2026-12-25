/**
 * Join the collection → folder → request scripts of one phase into the single
 * script the sandbox evaluates. Shared by the app's runner
 * (`flattenRunnables.ts`) and the CLI loader so both build the same text.
 *
 * Postman runs each level in its own scope, so collections routinely declare
 * the same `const` / `let` at two levels. Each part goes in its own block when
 * there are several: `let` / `const` / `class` stay local to their level (no
 * "redeclaration" SyntaxError), while `var`, function declarations (sloppy
 * mode, Annex B) and implicit globals are still shared as before. A single
 * part is returned as-is, keeping its line numbers in error messages. With
 * `levels` (the parts are the collection's, its folders' and the request's, for
 * one run and not for saving) each block opens with a marker, so an error names
 * the script and the line in it (see {@link scriptLine}).
 */
export function combineScripts(
  parts: ReadonlyArray<string | undefined>,
  { levels = false }: { levels?: boolean } = {}
): string | undefined {
  const nonEmpty = parts.flatMap((script, index) =>
    typeof script === 'string' && script.trim() !== '' ? [{ script, index }] : []
  );
  if (nonEmpty.length <= 1) return nonEmpty[0]?.script;
  const last = parts.length - 1;
  const open = (index: number) => {
    if (!levels) return '{';
    const owner = index === last ? 'request' : index === 0 ? 'collection' : 'folder';
    return `{ ${MARKER}${owner}`;
  };
  return nonEmpty.map(({ script, index }) => `${open(index)}\n${script}\n}`).join('\n');
}

const MARKER = '//restura-script:';

/** Where line `line` of a script is, for people: in its own part when it was combined. */
export function scriptLine(script: string, line: number): string {
  const lines = script.split('\n');
  for (let at = Math.min(line, lines.length) - 1; at >= 0; at--) {
    const [, owner] = /^\{ \/\/restura-script:(\w+)$/.exec(lines[at] ?? '') ?? [];
    if (owner) return `line ${line - at - 1} of the ${owner} script`;
  }
  return `line ${line}`;
}
