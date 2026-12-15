/** Keep table semantics intact while moving horizontal scrolling to a wrapper. */
export default function scrollTables() {
  /** @param {import('hast').Root | import('hast').Element} parent */
  function wrap(parent) {
    for (const [index, child] of parent.children.entries()) {
      if (child.type !== 'element') continue;
      if (child.tagName !== 'table') {
        wrap(child);
        continue;
      }
      parent.children[index] = {
        type: 'element',
        tagName: 'div',
        properties: {
          className: ['doc-table-scroll'],
          tabIndex: 0,
          role: 'region',
          ariaLabel: 'Scrollable table',
        },
        children: [child],
      };
    }
  }
  return wrap;
}
