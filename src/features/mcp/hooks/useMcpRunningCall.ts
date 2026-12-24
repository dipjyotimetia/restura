import { useCallback, useEffect, useRef, useState } from 'react';

export interface McpRunningCall {
  /** Name of the tool or prompt being called, or null when idle. */
  name: string | null;
  run: (name: string, call: (signal: AbortSignal) => Promise<void>) => Promise<void>;
  cancel: () => void;
}

/**
 * The call in flight and its Cancel. The builder owns it, so it outlives the
 * form when another catalog tab (Log, Events) is opened. Changing `resetKey`
 * (another request tab) drops the call.
 */
export function useMcpRunningCall(resetKey?: string | null): McpRunningCall {
  const [name, setName] = useState<string | null>(null);
  const calls = useRef(new Map<string | null | undefined, AbortController>());

  useEffect(() => {
    const running = calls.current;
    return () => {
      running.get(resetKey)?.abort();
      running.delete(resetKey);
      setName(null);
    };
  }, [resetKey]);

  const run = useCallback<McpRunningCall['run']>(
    async (callName, call) => {
      const controller = new AbortController();
      calls.current.set(resetKey, controller);
      setName(callName);
      try {
        await call(controller.signal);
      } finally {
        if (calls.current.get(resetKey) === controller) {
          calls.current.delete(resetKey);
          setName(null);
        }
      }
    },
    [resetKey]
  );
  const cancel = useCallback(() => calls.current.get(resetKey)?.abort(), [resetKey]);

  return { name, run, cancel };
}
