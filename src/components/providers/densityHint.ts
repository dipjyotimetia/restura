/**
 * The density setting lives in the async-hydrated settings store, so a reload
 * would first lay out at the default density and then jump. The last applied
 * value is mirrored through `secureStorage` (a synchronous plain read for this
 * non-sensitive key) and applied by `main.tsx`
 * before React mounts; `AccentProvider` keeps it in step once settings load.
 */
import { secureStorage } from '@/lib/shared/secure-storage';

const DENSITY_HINT_KEY = 'restura:density';

/** Mirrors the density onto `<html data-density>`; globals.css rescales for it. */
export function applyDensity(density: string | undefined): void {
  const root = document.documentElement;
  if (density === 'compact') root.dataset.density = 'compact';
  else delete root.dataset.density;
}

export function rememberDensity(density: string | undefined): void {
  // secureStorage swallows storage errors: the density still applies once
  // settings load.
  if (density === 'compact') secureStorage.set(DENSITY_HINT_KEY, 'compact');
  else secureStorage.remove(DENSITY_HINT_KEY);
}

/** Applies the remembered density before the first render. */
export function applyDensityHint(): void {
  if (secureStorage.get(DENSITY_HINT_KEY) === 'compact') applyDensity('compact');
}
