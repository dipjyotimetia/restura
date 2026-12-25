import { useEffect, useEffectEvent } from 'react';

const OPEN_ENVIRONMENTS_EVENT = 'restura:open-environments';

/** Set until the environment manager, which loads on first use, has picked it up. */
let environmentToShow: string | null = null;

/** Open the environment manager on one environment, without making it the active one. */
export function showEnvironment(id: string): void {
  environmentToShow = id;
  window.dispatchEvent(new CustomEvent(OPEN_ENVIRONMENTS_EVENT));
}

/** Calls `onShow` for {@link showEnvironment}, also for a call made before the first mount. */
export function useShownEnvironment(onShow: (id: string) => void): void {
  const show = useEffectEvent(onShow);
  useEffect(() => {
    const listener = () => {
      const id = environmentToShow;
      environmentToShow = null;
      if (id) show(id);
    };
    listener();
    window.addEventListener(OPEN_ENVIRONMENTS_EVENT, listener);
    return () => window.removeEventListener(OPEN_ENVIRONMENTS_EVENT, listener);
  }, []);
}
