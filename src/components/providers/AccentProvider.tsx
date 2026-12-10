'use client';

import { useTheme } from 'next-themes';
import { type ReactNode, useEffect } from 'react';
import { PROTOCOL_ACCENTS } from '@/lib/shared/protocolAccent';
import { useRequestStore } from '@/store/useRequestStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import type { SpatialAccent } from '@/types';

interface Rgb {
  r: number;
  g: number;
  b: number;
}

const COBALT_FALLBACK: Rgb = { r: 46, g: 145, b: 255 };

function hexToRgb(hex: string): Rgb {
  const cleaned = hex.replace('#', '');
  if (cleaned.length !== 6) return COBALT_FALLBACK;
  const r = parseInt(cleaned.slice(0, 2), 16);
  const g = parseInt(cleaned.slice(2, 4), 16);
  const b = parseInt(cleaned.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return COBALT_FALLBACK;
  return { r, g, b };
}

function rgbaString({ r, g, b }: Rgb, alpha: number): string {
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// Alpha tables paired with the `--sp-accent-glow-*` CSS variable names.
// Dark surfaces eat luminance — pump alphas slightly to keep focus rings
// and accent glows visible at the same perceived intensity.
const ALPHAS_LIGHT = [
  ['--sp-accent-glow-88', 0.53],
  ['--sp-accent-glow-55', 0.33],
  ['--sp-accent-glow-33', 0.2],
  ['--sp-accent-glow-26', 0.15],
  ['--sp-accent-glow-15', 0.08],
] as const;

const ALPHAS_DARK = [
  ['--sp-accent-glow-88', 0.65],
  ['--sp-accent-glow-55', 0.4],
  ['--sp-accent-glow-33', 0.25],
  ['--sp-accent-glow-26', 0.18],
  ['--sp-accent-glow-15', 0.1],
] as const;

/**
 * Watches useSettingsStore.settings.accent and the resolved theme; writes the
 * corresponding Spatial Depth accent CSS variables to :root. With
 * `accentFollowsProtocol` on, the active tab's protocol colour replaces the
 * preset. Also mirrors the density setting onto `<html data-density>`. The glow alpha
 * curve is tuned per theme so dark mode doesn't dim focus rings after an
 * accent change.
 */
export function AccentProvider({ children }: { children: ReactNode }) {
  const preset = useSettingsStore((s) => s.settings.accent) ?? ('#2e91ff' as SpatialAccent);
  const followProtocol = useSettingsStore((s) => s.settings.accentFollowsProtocol ?? false);
  // Only subscribe to the active tab's mode while the option is on, so tab
  // switches don't re-render the app root for users who left it off.
  const activeMode = useRequestStore((s) => {
    if (!followProtocol) return null;
    const tab = s.tabs.find((t) => t.id === s.activeTabId);
    return tab ? (tab.modeOverride ?? tab.request.type) : null;
  });
  const accent = activeMode ? PROTOCOL_ACCENTS[activeMode] : preset;
  const { resolvedTheme } = useTheme();

  useEffect(() => {
    const root = document.documentElement;
    const rgb = hexToRgb(accent);
    const alphas = resolvedTheme === 'dark' ? ALPHAS_DARK : ALPHAS_LIGHT;
    root.style.setProperty('--sp-accent', accent);
    for (const [name, alpha] of alphas) {
      root.style.setProperty(name, rgbaString(rgb, alpha));
    }
  }, [accent, resolvedTheme]);

  // UI density rides a root attribute; globals.css rescales --spacing for it.
  const density = useSettingsStore((s) => s.settings.density);
  useEffect(() => {
    const root = document.documentElement;
    if (density === 'compact') root.dataset.density = 'compact';
    else delete root.dataset.density;
  }, [density]);

  return <>{children}</>;
}
