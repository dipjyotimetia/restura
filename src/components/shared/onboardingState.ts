import { secureStorage } from '@/lib/shared/secure-storage';

// First-run onboarding state, kept apart from the tour component so the app
// shell can read it without pulling the tour (loaded on first replay) into the
// entry bundle.

export const ONBOARDING_KEY = 'restura-onboarding-completed';

/** True once the user has finished (or skipped past) first-run onboarding. */
export function hasCompletedOnboarding(): boolean {
  return secureStorage.get(ONBOARDING_KEY) !== null;
}

/** Persist first-run completion so neither the tour nor the welcome screen reappears. */
export function markOnboardingComplete(): void {
  secureStorage.set(ONBOARDING_KEY, 'true');
}

/** Window event that reopens the tour from the start (e.g. from the command palette). */
export const REPLAY_ONBOARDING_EVENT = 'restura:replay-onboarding';
