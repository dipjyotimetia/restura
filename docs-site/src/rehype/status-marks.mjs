/**
 * Draw the ✅ ⚠️ ❌ marks used in tables and legends as small labelled icons.
 * The Markdown keeps the characters, so it stays readable on GitHub and in
 * the plain-text bundles; the site shows the same marks in every font and theme.
 */
const marks = {
  '✅': { name: 'yes', label: 'Yes' },
  '⚠️': { name: 'partial', label: 'Partial' },
  '❌': { name: 'no', label: 'No' },
};
const pattern = /(✅|⚠️|❌)/;

export default function statusMarks() {
  /** @param {import('hast').Root | import('hast').Element} parent */
  function walk(parent) {
    parent.children = parent.children.flatMap((child) => {
      if (child.type === 'text' && pattern.test(child.value)) {
        return child.value
          .split(pattern)
          .filter(Boolean)
          .map((part) =>
            part in marks
              ? {
                  type: 'element',
                  tagName: 'span',
                  properties: {
                    className: ['mark', `mark-${marks[part].name}`],
                    role: 'img',
                    ariaLabel: marks[part].label,
                  },
                  children: [],
                }
              : { type: 'text', value: part }
          );
      }
      if ('children' in child && child.tagName !== 'code') walk(child);
      return [child];
    });
  }
  return walk;
}
