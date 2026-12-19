import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import * as consoleFormat from '@/lib/shared/console-format';
import * as constants from '@/lib/shared/constants';
import { MethodChip } from '../MethodChip';
import { ProtoChip } from '../ProtoChip';

/**
 * Method and protocol colours have one source of truth: the `--color-method-*`
 * and `--color-proto-*` tokens rendered by MethodChip / ProtoChip. The old
 * palette maps disagreed (POST was amber in the sidebar, blue in the console).
 */

const root = resolve(__dirname, '../../../../..');
const CALL_SITES = [
  'src/features/collections/components/CollectionTree.tsx',
  'src/features/collections/components/SidebarHistoryPanel.tsx',
  'src/features/collections/components/CollectionRunnerDialog.tsx',
  'src/features/collections/components/CollectionRunDetail.tsx',
  'src/components/shared/RunsPanel.tsx',
  'src/features/http/components/NetworkConsole/DiskTab.tsx',
  'src/features/http/components/NetworkConsole/RequestEntryItem.tsx',
  'src/features/http/components/NetworkConsole/EntryExpandDialog.tsx',
  'src/features/http/components/NetworkConsole/NetworkEntryDetail.tsx',
];

describe('method / protocol colour source of truth', () => {
  it('no longer exports the legacy palette maps', () => {
    expect(Object.keys(constants).sort()).toMatchInlineSnapshot(`
      [
        "SIDEBAR_WIDTH",
      ]
    `);
    for (const name of ['methodColors', 'getMethodColor', 'getStatusBadgeColor']) {
      expect(consoleFormat, name).not.toHaveProperty(name);
    }
  });

  it.each(CALL_SITES)('%s uses no raw method/protocol palette classes', (file) => {
    const src = readFileSync(resolve(root, file), 'utf8');
    expect(src).not.toMatch(
      /\b(?:METHOD_COLORS|PROTOCOL_COLORS|PROTOCOL_LABELS|STATUS_COLORS|getMethodColor|getStatusBadgeColor)\b/
    );
    expect(src).not.toMatch(
      /\b(?:bg|text|border)-(?:emerald|amber|blue|red|purple|orange|cyan|fuchsia|violet|indigo|pink|teal|gray|rose|sky)-\d{2,3}\b/
    );
  });

  it('renders POST with the same token in every chip size', () => {
    const { container } = render(
      <>
        <MethodChip method="POST" />
        <MethodChip method="post" size="sm" />
      </>
    );
    const colours = [...container.querySelectorAll('span')]
      .map((el) => (el as HTMLElement).style.color)
      .filter(Boolean);
    // Both sizes draw from the one POST token: the URL-bar chip on its tint,
    // the list chip as plain coloured text (no tint fill).
    expect(colours).toHaveLength(2);
    for (const colour of colours) expect(colour).toContain('var(--color-method-post)');
    const [md, sm] = [...container.querySelectorAll('span')] as HTMLElement[];
    expect(md?.style.background).toContain('var(--color-method-post)');
    expect(sm?.style.background).toBe('');
  });
});

describe('ProtoChip glyph', () => {
  it('shows an aria-hidden protocol glyph by default', () => {
    const { container } = render(<ProtoChip protocol="kafka" />);
    const chip = container.firstElementChild as HTMLElement;
    const svg = chip.querySelector('svg');
    expect(svg).not.toBeNull();
    expect(svg?.getAttribute('aria-hidden')).toBe('true');
    expect(chip.textContent).toBe('Kafka');
    // Neutral chip: the protocol colour rides the glyph only, never a fill.
    expect((svg as SVGElement | null)?.style.color).toBe('var(--color-proto-kafka)');
    expect(chip.style.background).toBe('');
  });

  it('omits the glyph when icon is false', () => {
    const { container } = render(<ProtoChip protocol="socketio" icon={false} />);
    expect(container.querySelector('svg')).toBeNull();
  });

  it('gives each protocol a different glyph', () => {
    const protocols = [
      'http',
      'grpc',
      'websocket',
      'graphql',
      'mcp',
      'sse',
      'kafka',
      'mqtt',
      'socketio',
    ];
    const glyphs = protocols.map((p) => {
      const { container, unmount } = render(<ProtoChip protocol={p} />);
      const cls = container.querySelector('svg')?.getAttribute('class') ?? '';
      unmount();
      return cls.split(/\s+/).find((c) => c.startsWith('lucide-') && c !== 'lucide-icon');
    });
    expect(new Set(glyphs).size).toBe(protocols.length);
  });
});
