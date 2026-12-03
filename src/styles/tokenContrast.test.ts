import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * WCAG 1.4.3 guard for the method / protocol / status colour tokens (U-2).
 * Each is a `light-dark(<light>, <dark>)` pair: the light shade must read as
 * text on white, on the raised light surface and on its own 15% tint; the dark
 * shade on the dark surface.
 */

const css = readFileSync(resolve(__dirname, 'globals.css'), 'utf8');

type Rgb = [number, number, number];
const toLin = (v: number) => {
  const x = v / 255;
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
};
const lum = ([r, g, b]: Rgb) => 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
const ratio = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};
const hex = (h: string): Rgb => {
  const n = Number.parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const mix = (fg: Rgb, bg: Rgb, a: number): Rgb =>
  fg.map((v, i) => Math.round(v * a + (bg[i] as number) * (1 - a))) as Rgb;

const WHITE: Rgb = [255, 255, 255];
const SURFACE_HI: Rgb = [247, 248, 250]; // oklch(97.3% .006 264)
const DARK_SURFACE: Rgb = [29, 33, 45]; // ~ oklch(20.5% .015 267)

const tokens = [
  ...css.matchAll(
    /--color-((?:method|proto|success|warning|danger|info|neutral)[a-z-]*): light-dark\((#[0-9a-f]{6}), (#[0-9a-f]{6})\);/g
  ),
].map((m) => ({ name: m[1] as string, light: hex(m[2] as string), dark: hex(m[3] as string) }));

describe('status / method colour tokens', () => {
  it('declares light-dark pairs for every token', () => {
    expect(tokens.length).toBeGreaterThanOrEqual(20);
  });

  for (const t of tokens) {
    it(`${t.name}: light shade >= 4.5:1 on white, surface and own tint`, () => {
      expect(ratio(t.light, WHITE)).toBeGreaterThanOrEqual(4.5);
      expect(ratio(t.light, SURFACE_HI)).toBeGreaterThanOrEqual(4.5);
      expect(ratio(t.light, mix(t.light, SURFACE_HI, 0.15))).toBeGreaterThanOrEqual(4.5);
    });
    it(`${t.name}: dark shade >= 4.5:1 on the dark surface`, () => {
      expect(ratio(t.dark, DARK_SURFACE)).toBeGreaterThanOrEqual(4.5);
    });
  }

  it('.sp-cta fills with the white-label-safe accent token', () => {
    expect(css).toMatch(/\.sp-cta\s*\{\s*background: var\(--sp-accent-fill\)/);
    expect(css).toMatch(/--sp-accent-fill: light-dark\([\s\S]*?min\(l, 0\.55\)/);
  });
});
