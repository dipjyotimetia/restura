import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  capabilities,
  capabilitiesIn,
  capabilityGroups,
  notesHtml,
} from '../src/data/capabilities';

const matrixPage = readFileSync(
  resolve(import.meta.dirname, '../src/content/docs/reference/capability-matrix.mdx'),
  'utf8'
);

describe('capability matrix data', () => {
  it('puts every area in exactly one group', () => {
    const grouped = capabilityGroups.flatMap((group) => [...group.areas]);
    expect(new Set(grouped).size).toBe(grouped.length);
    for (const row of capabilities) expect(grouped).toContain(row.area);
  });

  it('renders every group on the matrix page, so no capability is left out', () => {
    for (const group of capabilityGroups) {
      expect(matrixPage).toContain(`<CapabilityTable group="${group.id}" />`);
    }
    const shown = capabilityGroups.flatMap((group) => capabilitiesIn(group.id));
    expect(shown).toHaveLength(capabilities.length);
  });

  it('escapes HTML in notes and keeps code spans', () => {
    expect(notesHtml('send `<name>` & <b>x</b>')).toBe(
      'send <code>&lt;name&gt;</code> &amp; &lt;b&gt;x&lt;/b&gt;'
    );
  });
});
