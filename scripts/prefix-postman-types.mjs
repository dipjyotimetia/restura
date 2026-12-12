export function prefixPostmanTypes(ts, prefix) {
  const names = [...ts.matchAll(/^export (?:interface|type) (\w+)/gm)].map((m) => m[1]);
  const isComment = (line) => /^\s*(\/\*|\*|\/\/)/.test(line);
  const renames = names
    .filter((n) => !n.startsWith(prefix))
    .map((n) => ({ re: new RegExp(`\\b${n}\\b`, 'g'), to: `${prefix}${n}` }));
  return ts
    .split('\n')
    .map((line) =>
      isComment(line) ? line : renames.reduce((l, { re, to }) => l.replace(re, () => to), line)
    )
    .join('\n');
}
