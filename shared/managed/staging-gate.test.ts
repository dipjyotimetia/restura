import { describe, expect, it } from 'vitest';
import {
  executeManagedStaging,
  type ManagedAction,
  type ManagedGateDeps,
  type StartReceipt,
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

const CANARY = 'canary-secret-7f3a';

function harness() {
  const calls: string[] = [];
  const events: unknown[] = [];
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
      events.push(event);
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
    acknowledgeTerminal: async (event) => {
      calls.push('terminal');
      events.push(event);
      return true;
    },
    auditTimeoutMs: 200,
  };
  return {
    deps,
    calls,
    events,
    advance: () => {
      now = 10;
    },
    setPolicy: (next: VerifiedPolicy | undefined) => {
      policy = next;
    },
  };
}

type Harness = ReturnType<typeof harness>;

const sends = (calls: string[]) => calls.filter((entry) => entry === 'send').length;

const policyWith = (patch: Partial<VerifiedPolicy>): VerifiedPolicy => ({
  revision: 'revision-1',
  expiresAt: 10,
  stagingTargets: [{ id: 'stage', url: action.url, methods: ['GET'] }],
  ...patch,
});

describe('managed staging HTTP gate', () => {
  it('dispatches only after matching start acknowledgment and persistence', async () => {
    const { deps, calls } = harness();
    await expect(executeManagedStaging(action, deps)).resolves.toEqual({
      status: 'dispatched',
      value: 200,
      receiptId: 'receipt-1',
    });
    expect(calls).toEqual(['start', 'persist', 'send', 'terminal']);
  });

  it('never grants a second send for a duplicate execution ID', async () => {
    const { deps, calls } = harness();
    await executeManagedStaging(action, deps);
    await expect(executeManagedStaging(action, deps)).resolves.toEqual({
      status: 'not_verified',
      reason: 'already_attempted',
    });
    expect(sends(calls)).toBe(1);
    expect(calls.filter((entry) => entry === 'start')).toHaveLength(1);
  });

  it('reports a failing claim store without consulting audit', async () => {
    const { deps, calls } = harness();
    await expect(
      executeManagedStaging(action, {
        ...deps,
        claimExecution: () => {
          throw new Error('store down');
        },
      })
    ).resolves.toEqual({ status: 'not_verified', reason: 'claim_failed' });
    expect(calls).toEqual([]);
  });

  const refusals: [string, (h: Harness) => ManagedGateDeps<number>, ManagedAction, string][] = [
    [
      'an absent policy',
      (h) => {
        h.setPolicy(undefined);
        return h.deps;
      },
      action,
      'policy_absent',
    ],
    [
      'an expired policy',
      (h) => {
        h.advance();
        return h.deps;
      },
      action,
      'policy_expired',
    ],
    [
      'an unverifiable policy source',
      (h) => ({
        ...h.deps,
        readVerifiedPolicy: () => {
          throw new Error('signature check failed');
        },
      }),
      action,
      'policy_absent',
    ],
    [
      'a malformed policy revision',
      (h) => {
        h.setPolicy(policyWith({ revision: 'bad revision!' }));
        return h.deps;
      },
      action,
      'policy_invalid',
    ],
    [
      'duplicate target records',
      (h) => {
        h.setPolicy(
          policyWith({
            stagingTargets: [
              { id: 'stage', url: action.url, methods: ['GET'] },
              { id: 'stage', url: action.url, methods: ['GET'] },
            ],
          })
        );
        return h.deps;
      },
      action,
      'policy_invalid',
    ],
    ['a denied method', (h) => h.deps, { ...action, method: 'HEAD' }, 'target_denied'],
    [
      'a changed destination',
      (h) => h.deps,
      { ...action, url: 'https://staging.example.test/other' },
      'target_denied',
    ],
    ['an unknown target', (h) => h.deps, { ...action, targetId: 'prod' }, 'target_denied'],
  ];

  it.each(refusals)(
    'refuses %s with zero audit or upstream calls',
    async (_name, arrange, request, reason) => {
      const h = harness();
      const deps = arrange(h);
      await expect(executeManagedStaging(request, deps)).resolves.toEqual({
        status: 'not_verified',
        reason,
      });
      expect(h.calls).toEqual([]);
    }
  );

  it.each([
    ['a non-GET/HEAD method', { ...action, method: 'POST' as unknown as 'GET' }],
    ['a plain-http target', { ...action, url: 'http://staging.example.test/receipt' }],
    ['credentials in the target', { ...action, url: 'https://u:p@staging.example.test/receipt' }],
    ['a query string', { ...action, url: 'https://staging.example.test/receipt?token=x' }],
    ['a non-canonical URL', { ...action, url: 'https://STAGING.example.test/receipt' }],
    ['a malformed digest', { ...action, actionDigest: 'nope' }],
    ['a malformed execution ID', { ...action, executionId: '../run' }],
  ])('rejects %s as an invalid action before any call', async (_name, request) => {
    const { deps, calls } = harness();
    await expect(executeManagedStaging(request, deps)).resolves.toEqual({
      status: 'not_verified',
      reason: 'action_invalid',
    });
    expect(calls).toEqual([]);
  });

  it('refuses a run without a usable identity', async () => {
    const { deps, calls } = harness();
    await expect(executeManagedStaging({ ...action, actorId: '' }, deps)).resolves.toEqual({
      status: 'not_verified',
      reason: 'identity_unavailable',
    });
    expect(calls).toEqual([]);
  });

  it('rejects an invalid audit timeout without burning the execution ID', async () => {
    const { deps, calls } = harness();
    await expect(executeManagedStaging(action, { ...deps, auditTimeoutMs: 0 })).resolves.toEqual({
      status: 'not_verified',
      reason: 'config_invalid',
    });
    expect(calls).toEqual([]);
    await expect(executeManagedStaging(action, deps)).resolves.toMatchObject({
      status: 'dispatched',
    });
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
    expect(result).toEqual({ status: 'not_verified', reason: 'policy_expired' });
    expect(calls).toEqual(['start', 'persist', 'terminal']);
  });

  it('does not send if the policy revision changes after the receipt', async () => {
    const h = harness();
    const start = h.deps.acknowledgeStart;
    const result = await executeManagedStaging(action, {
      ...h.deps,
      acknowledgeStart: async (event, signal) => {
        const receipt = await start(event, signal);
        h.setPolicy(policyWith({ revision: 'revision-2' }));
        return receipt;
      },
    });
    expect(result).toEqual({ status: 'not_verified', reason: 'policy_changed' });
    expect(sends(h.calls)).toBe(0);
  });

  it('does not send if the target scope narrows after the receipt', async () => {
    const h = harness();
    const start = h.deps.acknowledgeStart;
    const result = await executeManagedStaging(action, {
      ...h.deps,
      acknowledgeStart: async (event, signal) => {
        const receipt = await start(event, signal);
        h.setPolicy(
          policyWith({ stagingTargets: [{ id: 'stage', url: action.url, methods: ['HEAD'] }] })
        );
        return receipt;
      },
    });
    expect(result).toEqual({ status: 'not_verified', reason: 'target_denied' });
    expect(sends(h.calls)).toBe(0);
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
    expect(result).toEqual({
      status: 'not_verified',
      reason: 'audit_terminal_incomplete',
      outcome: 'policy-denied',
      receiptId: 'receipt-1',
    });
    expect(calls).toEqual(['start', 'persist']);
  });

  it.each([
    ['execution ID', { executionId: 'run-2' }],
    ['action digest', { actionDigest: 'b'.repeat(64) }],
    ['actor', { actorId: 'ci-2' }],
    ['target', { targetId: 'other' }],
    ['method', { method: 'HEAD' }],
    ['policy revision', { policyRevision: 'revision-0' }],
    ['receipt ID', { receiptId: '' }],
  ])('refuses a receipt with a mismatched %s before sending', async (_name, patch) => {
    const { deps, calls } = harness();
    await expect(
      executeManagedStaging(action, {
        ...deps,
        acknowledgeStart: async (event) =>
          ({ ...event, receiptId: 'receipt-1', ...patch }) as StartReceipt,
      })
    ).resolves.toEqual({ status: 'not_verified', reason: 'receipt_mismatch' });
    expect(calls).toEqual([]);
  });

  it('refuses failed or throwing receipt persistence before sending', async () => {
    const a = harness();
    const b = harness();
    await expect(
      executeManagedStaging(action, { ...a.deps, recordReceipt: () => false })
    ).resolves.toEqual({ status: 'not_verified', reason: 'receipt_unrecorded' });
    await expect(
      executeManagedStaging(action, {
        ...b.deps,
        recordReceipt: () => {
          throw new Error('disk full');
        },
      })
    ).resolves.toEqual({ status: 'not_verified', reason: 'receipt_unrecorded' });
    expect(a.calls).toEqual(['start']);
    expect(b.calls).toEqual(['start']);
  });

  it('separates a failing sink adapter from a timed-out receipt', async () => {
    const { deps, calls } = harness();
    await expect(
      executeManagedStaging(action, {
        ...deps,
        acknowledgeStart: async () => {
          throw new Error('sink unreachable');
        },
      })
    ).resolves.toEqual({ status: 'not_verified', reason: 'receipt_unconfirmed' });
    expect(calls).toEqual([]);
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
    ).resolves.toEqual({ status: 'not_verified', reason: 'receipt_timeout' });
    expect(startSignal?.aborted).toBe(true);
    expect(calls).toEqual([]);
  });

  it('does not send on a late receipt that arrives after the deadline', async () => {
    const { deps, calls } = harness();
    let release: (() => void) | undefined;
    const pending = executeManagedStaging(action, {
      ...deps,
      auditTimeoutMs: 1,
      acknowledgeStart: (event) =>
        new Promise<StartReceipt>((resolve) => {
          release = () => resolve({ ...event, receiptId: 'receipt-late' });
        }),
    });
    await expect(pending).resolves.toEqual({ status: 'not_verified', reason: 'receipt_timeout' });
    release?.();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(sends(calls)).toBe(0);
  });

  it('reports an unconfirmed dispatch when the upstream call throws', async () => {
    const { deps, calls, events } = harness();
    await expect(
      executeManagedStaging(action, {
        ...deps,
        dispatch: async () => {
          calls.push('send');
          throw new Error('socket reset');
        },
      })
    ).resolves.toEqual({ status: 'not_verified', reason: 'dispatch_unconfirmed' });
    expect(calls).toEqual(['start', 'persist', 'send', 'terminal']);
    expect(events.at(-1)).toMatchObject({ outcome: 'uncertain' });
  });

  it('keeps a sent but unaudited run distinguishable from a denied one', async () => {
    const { deps, calls } = harness();
    await expect(
      executeManagedStaging(action, {
        ...deps,
        acknowledgeTerminal: async () => false,
      })
    ).resolves.toEqual({
      status: 'not_verified',
      reason: 'audit_terminal_incomplete',
      outcome: 'returned',
      receiptId: 'receipt-1',
    });
    expect(calls).toEqual(['start', 'persist', 'send']);
  });

  it('treats a throwing or timed-out terminal event as incomplete audit, never a pass', async () => {
    const a = harness();
    const b = harness();
    await expect(
      executeManagedStaging(action, {
        ...a.deps,
        acknowledgeTerminal: async () => {
          throw new Error('sink down');
        },
      })
    ).resolves.toMatchObject({ reason: 'audit_terminal_incomplete', outcome: 'returned' });
    await expect(
      executeManagedStaging(action, {
        ...b.deps,
        auditTimeoutMs: 1,
        acknowledgeTerminal: () => new Promise(() => {}),
      })
    ).resolves.toMatchObject({ reason: 'audit_terminal_incomplete', outcome: 'returned' });
  });

  it('keeps a canary in the target out of start and terminal audit events', async () => {
    const h = harness();
    const canaryAction = { ...action, url: `https://staging.example.test/${CANARY}` };
    h.setPolicy(
      policyWith({ stagingTargets: [{ id: 'stage', url: canaryAction.url, methods: ['GET'] }] })
    );
    const result = await executeManagedStaging(canaryAction, {
      ...h.deps,
      dispatch: async () => 200,
    });
    expect(result).toMatchObject({ status: 'dispatched' });
    expect(h.events).toHaveLength(2);
    expect(JSON.stringify(h.events)).not.toContain(CANARY);
    expect(JSON.stringify(result)).not.toContain(CANARY);
  });
});
