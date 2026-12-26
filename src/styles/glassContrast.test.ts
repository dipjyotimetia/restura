import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The panes are translucent, so what sits behind them is part of the text's
 * background. This composites pane + tint over the flat canvas (--sp-bg) and
 * checks WCAG 1.4.3 there.
 */
const css = readFileSync(resolve(__dirname, 'globals.css'), 'utf8');

type Rgb = readonly [number, number, number];
type Theme = 'light' | 'dark';

/** An opaque token, read from the stylesheet so the test follows it. */
function opaque(token: string): Record<Theme, Rgb> {
  const m = new RegExp(`${token}: light-dark\\(#([0-9a-f]{6}), #([0-9a-f]{6})\\);`).exec(css);
  if (!m) throw new Error(`${token} is not a light-dark() pair of hex colours`);
  const rgb = (hex: string): Rgb => [
    Number.parseInt(hex.slice(0, 2), 16),
    Number.parseInt(hex.slice(2, 4), 16),
    Number.parseInt(hex.slice(4, 6), 16),
  ];
  return { light: rgb(m[1] as string), dark: rgb(m[2] as string) };
}
const CANVAS = opaque('--sp-bg');
/** --sp-text in sRGB: oklch(18.9% .028 268) and oklch(95.8% .011 270). */
const TEXT: Record<Theme, Rgb> = { light: [14, 19, 32], dark: [238, 241, 249] };

const lin = (v: number) => {
  const x = v / 255;
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
};
const lum = ([r, g, b]: Rgb) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const ratio = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};
const over = (fg: Rgb, alpha: number, bg: Rgb): Rgb => [
  fg[0] * alpha + bg[0] * (1 - alpha),
  fg[1] * alpha + bg[1] * (1 - alpha),
  fg[2] * alpha + bg[2] * (1 - alpha),
];

/** Reads `--name: light-dark(rgb(r g b / a), rgb(r g b / a))`. */
function tint(name: string, theme: Theme): { rgb: Rgb; alpha: number } {
  const decl = new RegExp(`${name}: light-dark\\(([^;]+)\\);`).exec(css)?.[1] ?? '';
  const parts = [...decl.matchAll(/rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)/g)];
  const m = parts[theme === 'light' ? 0 : 1];
  if (!m) throw new Error(`${name} is not a light-dark() pair of rgb() tints`);
  return { rgb: [Number(m[1]), Number(m[2]), Number(m[3])], alpha: Number(m[4]) };
}

function textAlpha(name: string, theme: Theme): number {
  const decl = new RegExp(`${name}: light-dark\\(([^;]+)\\);`).exec(css)?.[1] ?? '';
  const alphas = [...decl.matchAll(/\/ ([\d.]+)\)/g)].map((m) => Number(m[1]));
  return alphas[theme === 'light' ? 0 : 1] as number;
}

describe.each(['light', 'dark'] as const)('glass panes, %s theme', (theme) => {
  const layer = (name: string, bg: Rgb) => {
    const t = tint(name, theme);
    return over(t.rgb, t.alpha, bg);
  };
  const pane = layer('--sp-pane', CANVAS[theme]);
  const overlay = opaque('--sp-overlay')[theme];
  const surfaces: Array<[string, Rgb]> = [
    ['pane', pane],
    ['raised card', layer('--sp-surface', pane)],
    ['strong step', layer('--sp-surface-hi', pane)],
    ['well', layer('--sp-surface-lo', pane)],
    ['code well', layer('--sp-code', pane)],
    ['hovered row', layer('--sp-hover-bg', pane)],
    ['overlay', overlay],
    ['hovered row in an overlay', layer('--sp-hover-bg', overlay)],
  ];

  it.each(surfaces)('muted and dim text reach 4.5:1 on the %s', (_name, bg) => {
    for (const token of ['--sp-text-muted', '--sp-text-dim']) {
      const fg = over(TEXT[theme], textAlpha(token, theme), bg);
      expect(ratio(fg, bg), token).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('panes are near-opaque', () => {
    expect(tint('--sp-pane', theme).alpha).toBeGreaterThanOrEqual(0.94);
  });

  it('muted text reaches 4.5:1 on the bare canvas (top bar, tab row)', () => {
    const bg = CANVAS[theme];
    expect(
      ratio(over(TEXT[theme], textAlpha('--sp-text-muted', theme), bg), bg)
    ).toBeGreaterThanOrEqual(4.5);
  });

  const colours = [
    ...css.matchAll(
      /--color-((?:method|proto|success|warning|danger|info)[a-z-]*): light-dark\((#[0-9a-f]{6}), (#[0-9a-f]{6})\);/g
    ),
  ].map((m) => {
    const n = Number.parseInt((m[theme === 'light' ? 2 : 3] as string).slice(1), 16);
    return { name: m[1] as string, rgb: [(n >> 16) & 255, (n >> 8) & 255, n & 255] as Rgb };
  });

  it.each([
    ['pane', pane],
    ['overlay', overlay],
  ])('status and method colours reach 4.5:1 on the %s', (_name, bg) => {
    expect(colours.length).toBeGreaterThanOrEqual(20);
    for (const { name, rgb } of colours) {
      expect(ratio(rgb, bg), name).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('danger and warning reach 4.5:1 on the bare canvas (the console button)', () => {
    const status = colours.filter(({ name }) => name === 'danger' || name === 'warning');
    expect(status).toHaveLength(2);
    for (const { name, rgb } of status) {
      expect(ratio(rgb, CANVAS[theme]), name).toBeGreaterThanOrEqual(4.5);
    }
  });
});

it('people who ask for less transparency or more contrast get opaque panes', () => {
  expect(css).toMatch(
    /prefers-reduced-transparency: reduce\), \(prefers-contrast: more\)[\s\S]*?--sp-pane: var\(--sp-solid\)/
  );
});

it('no surface blurs what is behind it', () => {
  expect(css).not.toContain('backdrop-filter');
});
