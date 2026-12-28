import { useCallback, useEffect, useState } from 'react';
import {
  hasCompletedOnboarding,
  markOnboardingComplete,
} from '@/components/shared/onboardingState';
import { loadSampleOnFirstVisit } from '@/features/collections/lib/addSampleCollection';
import { useWelcomeAutoDismiss } from './useWelcomeAutoDismiss';

/**
 * First-run welcome screen state, on every target (web and desktop): the
 * screen replaces the blank starter tab until the user makes a choice. The
 * command palette can bring it back (`openWelcome`).
 *
 * Two ways out, deliberately different:
 *  - `finishWelcome` — an explicit choice (sample request, new request, import,
 *    skip): hides the screen and persists completion.
 *  - `hideWelcome`, also called on an incidental tab change from elsewhere
 *    (sidebar, palette, shortcut): only hides it for this session, so the next
 *    launch still welcomes. Opening the tab that is already active changes no
 *    tab, so whoever opens it calls this.
 */
export function useFirstRunWelcome(): {
  showWelcome: boolean;
  finishWelcome: () => void;
  hideWelcome: () => void;
  openWelcome: () => void;
} {
  const [showWelcome, setShowWelcome] = useState(() => !hasCompletedOnboarding());

  useEffect(() => void loadSampleOnFirstVisit(), []);

  const finishWelcome = useCallback(() => {
    markOnboardingComplete();
    setShowWelcome(false);
  }, []);
  const openWelcome = useCallback(() => setShowWelcome(true), []);
  const hideWelcome = useCallback(() => setShowWelcome(false), []);
  useWelcomeAutoDismiss(showWelcome, hideWelcome);

  return { showWelcome, finishWelcome, hideWelcome, openWelcome };
}
