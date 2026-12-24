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
  const abortRef = useRef<AbortController | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: resetKey is the reset trigger
  useEffect(
    () => () => {
      abortRef.current?.abort();
      abortRef.current = null;
      setName(null);
    },
    [resetKey]
  );

  const run = useCallback<McpRunningCall['run']>(async (callName, call) => {
    const controller = new AbortController();
    abortRef.current = controller;
    setName(callName);
    try {
      await call(controller.signal);
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setName(null);
      }
    }
  }, []);
  const cancel = useCallback(() => abortRef.current?.abort(), []);

  return { name, run, cancel };
}
