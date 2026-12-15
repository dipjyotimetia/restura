/** Internal seam for an enrolled, managed staging run. No transport is wired here. */
export interface ManagedAction {
  readonly executionId: string;
  readonly actionDigest: string;
  readonly actorId: string;
  readonly targetId: string;
  readonly url: string;
  readonly method: 'GET' | 'HEAD';
}

export interface VerifiedPolicy {
  readonly revision: string;
  readonly expiresAt: number;
  readonly stagingTargets: readonly {
    readonly id: string;
    readonly url: string;
    readonly methods: readonly ('GET' | 'HEAD')[];
  }[];
}

type Start = Pick<
  ManagedAction,
  'executionId' | 'actionDigest' | 'actorId' | 'targetId' | 'method'
> & {
  readonly policyRevision: string;
};

export interface StartReceipt {
  readonly executionId: string;
  readonly actionDigest: string;
  readonly targetId: string;
  readonly policyRevision: string;
  readonly receiptId: string;
}

export type ManagedResult<T> =
  | { readonly status: 'dispatched'; readonly value: T; readonly receiptId: string }
  | {
      readonly status: 'not_verified';
      readonly reason:
        | 'action_invalid'
        | 'already_attempted'
        | 'policy_denied'
        | 'audit_start_unconfirmed'
        | 'dispatch_unconfirmed'
        | 'audit_terminal_incomplete';
    };

export interface ManagedGateDeps<T> {
  /** The trusted backend verifies signature and enrollment independently of request input. */
  readonly readVerifiedPolicy: () => VerifiedPolicy | undefined;
  readonly now: () => number;
  /**
   * Atomically reserve the execution ID before recording a start. A caller must use a
   * backend-owned ID store spanning attempts. Do not release a claim for automatic retry.
   */
  readonly claimExecution: (executionId: string) => boolean;
  /** Adapters must honor the signal and return only authenticated sink receipts. */
  readonly acknowledgeStart: (event: Start, signal: AbortSignal) => Promise<StartReceipt>;
  readonly recordReceipt: (receipt: StartReceipt) => boolean;
  /**
   * Execute this exact action once; the transport adapter must disallow redirects,
   * retries, and script/bridge sends. This gate does not replace transport guards.
   */
  readonly dispatch: (action: ManagedAction) => Promise<T>;
  readonly acknowledgeTerminal: (
    event: Start & { readonly outcome: 'returned' | 'uncertain' | 'policy-denied' },
    signal: AbortSignal
  ) => Promise<boolean>;
  readonly auditTimeoutMs: number;
}

const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(value);

function canonicalTarget(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.href === value
    );
  } catch {
    return false;
  }
}

async function auditWithin<T>(
  timeoutMs: number,
  fn: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(() => fn(controller.signal)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('Audit deadline exceeded'));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function allowedRevision<T>(action: ManagedAction, deps: ManagedGateDeps<T>): string | undefined {
  try {
    const policy = deps.readVerifiedPolicy();
    const now = deps.now();
    if (
      !policy ||
      !validId(policy.revision) ||
      !Number.isFinite(now) ||
      !Number.isFinite(policy.expiresAt) ||
      policy.expiresAt <= now
    ) {
      return undefined;
    }
    const records = policy.stagingTargets.filter((target) => target.id === action.targetId);
    const target = records[0];
    if (
      records.length === 1 &&
      target?.url === action.url &&
      target.methods.includes(action.method)
    ) {
      return policy.revision;
    }
  } catch {
    // Neither a policy source error nor a malformed runtime record grants access.
  }
  return undefined;
}

export async function executeManagedStaging<T>(
  input: ManagedAction,
  deps: ManagedGateDeps<T>
): Promise<ManagedResult<T>> {
  // Pick the fields explicitly; never spread possibly credential-bearing input into audit.
  const { executionId, actionDigest, actorId, targetId, method, url } = input;
  if (
    ![executionId, actorId, targetId].every(validId) ||
    !/^[a-f0-9]{64}$/.test(actionDigest) ||
    (method !== 'GET' && method !== 'HEAD') ||
    !canonicalTarget(url)
  ) {
    return { status: 'not_verified', reason: 'action_invalid' };
  }
  const action = Object.freeze({ executionId, actionDigest, actorId, targetId, method, url });
  const policyRevision = allowedRevision(action, deps);
  if (!policyRevision) return { status: 'not_verified', reason: 'policy_denied' };

  try {
    if (deps.claimExecution(executionId) !== true) {
      return { status: 'not_verified', reason: 'already_attempted' };
    }
  } catch {
    return { status: 'not_verified', reason: 'already_attempted' };
  }

  const event = Object.freeze({
    executionId,
    actionDigest,
    actorId,
    targetId,
    method,
    policyRevision,
  });
  const timeout = deps.auditTimeoutMs;
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 30_000) {
    return { status: 'not_verified', reason: 'audit_start_unconfirmed' };
  }

  let receiptId: string;
  try {
    const receipt = await auditWithin(timeout, (signal) => deps.acknowledgeStart(event, signal));
    if (
      receipt.executionId !== executionId ||
      receipt.actionDigest !== actionDigest ||
      receipt.targetId !== targetId ||
      receipt.policyRevision !== policyRevision ||
      !validId(receipt.receiptId)
    ) {
      return { status: 'not_verified', reason: 'audit_start_unconfirmed' };
    }
    receiptId = receipt.receiptId;
    const safeReceipt = Object.freeze({
      executionId,
      actionDigest,
      targetId,
      policyRevision,
      receiptId,
    });
    if (deps.recordReceipt(safeReceipt) !== true) {
      return { status: 'not_verified', reason: 'audit_start_unconfirmed' };
    }
  } catch {
    return { status: 'not_verified', reason: 'audit_start_unconfirmed' };
  }

  let result: ManagedResult<T>;
  let outcome: 'returned' | 'uncertain' | 'policy-denied';
  if (allowedRevision(action, deps) !== policyRevision) {
    result = { status: 'not_verified', reason: 'policy_denied' };
    outcome = 'policy-denied';
  } else {
    try {
      result = { status: 'dispatched', value: await deps.dispatch(action), receiptId };
      outcome = 'returned';
    } catch {
      result = { status: 'not_verified', reason: 'dispatch_unconfirmed' };
      outcome = 'uncertain';
    }
  }
  try {
    if (
      (await auditWithin(timeout, (signal) =>
        deps.acknowledgeTerminal(Object.freeze({ ...event, outcome }), signal)
      )) !== true
    ) {
      return { status: 'not_verified', reason: 'audit_terminal_incomplete' };
    }
  } catch {
    return { status: 'not_verified', reason: 'audit_terminal_incomplete' };
  }
  return result;
}
