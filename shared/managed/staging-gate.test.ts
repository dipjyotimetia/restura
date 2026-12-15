import { describe, expect, it } from 'vitest';
import {
  executeManagedStaging,
  type ManagedAction,
  type ManagedGateDeps,
  type VerifiedPolicy,
} from './staging-gate';

const action: ManagedAction = {
  executionId: 'run-1',
  actionDigest: 'a'.repeat(64),
  actorId: 'ci-1',
  targetId: 'stage',
  url: 'https://staging.example.test/receipt',
  method: 'GET',
};

function harness() {
  const calls: string[] = [];
  const claimed = new Set<string>();
  let now = 5;
  let policy: VerifiedPolicy | undefined = {
    revision: 'revision-1',
    expiresAt: 10,
    stagingTargets: [{ id: 'stage', url: action.url, methods: ['GET'] }],
  };
  const deps: ManagedGateDeps<number> = {
    readVerifiedPolicy: () => policy,
    now: () => now,
    claimExecution: (id) => {
      if (claimed.has(id)) return false;
      claimed.add(id);
      return true;
    },
    acknowledgeStart: async (event) => {
      calls.push('start');
      expect(event).not.toHaveProperty('url');
      return { ...event, receiptId: 'receipt-1' };
    },
    recordReceipt: () => {
      calls.push('persist');
      return true;
    },
    dispatch: async (request) => {
      calls.push('send');
      expect(request).toEqual(action);
      return 200;
    },
    acknowledgeTerminal: async () => {
      calls.push('terminal');
      return true;
    },
    auditTimeoutMs: 200,
  };
  return {
    deps,
    calls,
    advance: () => {
      now = 10;
    },
    clearPolicy: () => {
      policy = undefined;
    },
  };
}

describe('managed staging HTTP gate', () => {
  it('dispatches only after matching start acknowledgment and persistence', async () => {
    const { deps, calls } = harness();
    await expect(executeManagedStaging(action, deps)).resolves.toEqual({
      status: 'dispatched',
      value: 200,
      receiptId: 'receipt-1',
    });
    expect(calls).toEqual(['start', 'persist', 'send', 'terminal']);
    await expect(executeManagedStaging(action, deps)).resolves.toMatchObject({
      reason: 'already_attempted',
    });
    expect(calls.filter((entry) => entry === 'send')).toHaveLength(1);
  });

  it('refuses an absent, expired or non-matching policy without consulting audit', async () => {
    const expired = harness();
    expired.advance();
    const missing = harness();
    missing.clearPolicy();
    const wrong = harness();
    for (const h of [expired, missing, wrong]) {
      const request = h === wrong ? { ...action, method: 'HEAD' as const } : action;
      await expect(executeManagedStaging(request, h.deps)).resolves.toMatchObject({
        reason: 'policy_denied',
      });
      expect(h.calls).toEqual([]);
    }
  });

  it('does not send if policy expires while waiting for receipt', async () => {
    const { deps, calls, advance } = harness();
    const start = deps.acknowledgeStart;
    const terminal = deps.acknowledgeTerminal;
    const result = await executeManagedStaging(action, {
      ...deps,
      acknowledgeStart: async (event, signal) => {
        advance();
        return start(event, signal);
      },
      acknowledgeTerminal: async (event, signal) => {
        expect(event.executionId).toBe(action.executionId);
        expect(event.outcome).toBe('policy-denied');
        return terminal(event, signal);
      },
    });
    expect(result).toMatchObject({ reason: 'policy_denied' });
    expect(calls).toEqual(['start', 'persist', 'terminal']);
  });

  it('reports incomplete terminal audit on policy denial without dispatch', async () => {
    const { deps, calls, advance } = harness();
    const start = deps.acknowledgeStart;
    const result = await executeManagedStaging(action, {
      ...deps,
      acknowledgeStart: async (event, signal) => {
        advance();
        return start(event, signal);
      },
      acknowledgeTerminal: async () => false,
    });
    expect(result).toEqual({ status: 'not_verified', reason: 'audit_terminal_incomplete' });
    expect(calls).toEqual(['start', 'persist']);
  });

  it('refuses a mismatched receipt or failed persistence before sending', async () => {
    const a = harness();
    const b = harness();
    await expect(
      executeManagedStaging(action, {
        ...a.deps,
        acknowledgeStart: async (event) => ({
          ...event,
          targetId: 'other',
          receiptId: 'receipt-1',
        }),
      })
    ).resolves.toMatchObject({ reason: 'audit_start_unconfirmed' });
    await expect(
      executeManagedStaging(action, {
        ...b.deps,
        recordReceipt: () => false,
      })
    ).resolves.toMatchObject({ reason: 'audit_start_unconfirmed' });
    expect(a.calls).toEqual([]);
    expect(b.calls).toEqual(['start']);
  });

  it('aborts an unacknowledged start without sending', async () => {
    const { deps, calls } = harness();
    let startSignal: AbortSignal | undefined;
    await expect(
      executeManagedStaging(action, {
        ...deps,
        auditTimeoutMs: 1,
        acknowledgeStart: (_event, signal) => {
          startSignal = signal;
          return new Promise(() => {});
        },
      })
    ).resolves.toMatchObject({ reason: 'audit_start_unconfirmed' });
    expect(startSignal?.aborted).toBe(true);
    expect(calls).toEqual([]);
  });

  it('does not expose the response as verified if terminal audit is incomplete', async () => {
    const { deps, calls } = harness();
    await expect(
      executeManagedStaging(action, {
        ...deps,
        acknowledgeTerminal: async () => false,
      })
    ).resolves.toEqual({ status: 'not_verified', reason: 'audit_terminal_incomplete' });
    expect(calls).toEqual(['start', 'persist', 'send']);
  });
});
