import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';
import { Segmented } from '@/components/ui/spatial';
import { cn } from '@/lib/shared/utils';
import { useActiveTabId } from '@/store/selectors';
import { useRequestStore } from '@/store/useRequestStore';

// On its side a phone leaves a pane too short to use, so the pane scrolls.
const PANE = 'min-h-0 flex-1 short:overflow-y-auto';
const PANE_BODY = 'flex h-full flex-col short:min-h-[300px]';

type Pane = 'request' | 'response';

const ShowResponseContext = createContext<() => void>(() => {});

/** Bring the response pane forward on a phone; does nothing beside a split. */
export function useShowResponsePane(): () => void {
  return useContext(ShowResponseContext);
}

/**
 * The request/response split on a phone, where two half-height panes are too
 * small to work in: one pane at a time, with a switch. Sending brings the
 * response forward; another tab starts on its request. Both panes stay mounted,
 * so drafts, scroll and the target bar (portalled out of the builder) survive.
 */
export function PaneSwitch({ children }: { children: [ReactNode, ReactNode] }) {
  const activeTabId = useActiveTabId();
  const isLoading = useRequestStore((s) => s.isLoading);
  const [shown, setShown] = useState<{ tabId: string | null; pane: Pane }>({
    tabId: activeTabId,
    pane: 'request',
  });
  const pane = shown.tabId === activeTabId ? shown.pane : 'request';
  const show = (next: Pane) => setShown({ tabId: activeTabId, pane: next });

  useEffect(() => {
    if (isLoading) setShown({ tabId: activeTabId, pane: 'response' });
  }, [isLoading, activeTabId]);

  return (
    <ShowResponseContext.Provider value={() => show('response')}>
      <div className="flex h-full min-h-0 flex-col overflow-hidden">
        <div className="shrink-0 px-3 pt-2.5 short:pt-1.5">
          <Segmented<Pane>
            fullWidth
            ariaLabel="Visible pane"
            value={pane}
            onChange={show}
            options={[
              { value: 'request', label: 'Request' },
              { value: 'response', label: 'Response' },
            ]}
          />
        </div>
        <div className={cn(PANE, pane !== 'request' && 'hidden')}>
          <div className={PANE_BODY}>{children[0]}</div>
        </div>
        <div className={cn(PANE, pane !== 'response' && 'hidden')}>
          <div className={PANE_BODY}>{children[1]}</div>
        </div>
      </div>
    </ShowResponseContext.Provider>
  );
}
