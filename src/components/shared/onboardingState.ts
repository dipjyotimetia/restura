import { secureStorage } from '@/lib/shared/secure-storage';

// Whether this browser or computer has been past the first-run welcome screen.

export const ONBOARDING_KEY = 'restura-onboarding-completed';

/** True once the user has finished (or skipped past) first-run onboarding. */
export function hasCompletedOnboarding(): boolean {
  return secureStorage.get(ONBOARDING_KEY) !== null;
}

/** Persist first-run completion so the welcome screen does not reappear by itself. */
export function markOnboardingComplete(): void {
  secureStorage.set(ONBOARDING_KEY, 'true');
}
