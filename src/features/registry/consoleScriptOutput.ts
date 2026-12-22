import type { ConsoleLog, ConsoleTest } from '@/store/useConsoleStore';
import type { ProtocolScriptResult } from './types';

/** Both script phases of one send, in the shape a console entry holds. */
export function consoleScriptOutput(scripts: ProtocolScriptResult | undefined): {
  logs: ConsoleLog[];
  tests: ConsoleTest[];
} {
  return {
    logs: [...(scripts?.preRequest?.logs ?? []), ...(scripts?.test?.logs ?? [])],
    tests: (scripts?.test?.tests ?? []).map((test) => ({
      name: test.name,
      passed: test.passed,
      ...(test.error ? { error: test.error } : {}),
    })),
  };
}
