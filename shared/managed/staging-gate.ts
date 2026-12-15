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
  readonly actorId: string;
  readonly targetId: string;
  readonly method: 'GET' | 'HEAD';
  readonly policyRevision: string;
  readonly receiptId: string;
}

/** What happened to the upstream send, as reported to the terminal audit event. */
export type ManagedOutcome = 'returned' | 'uncertain' | 'policy-denied';

/**
 * Fixed reason codes. None of them echoes input, so they are safe to export as audit or
 * report metadata. A receipt only evidences the sink's acknowledgment of the start event;
 * it never proves that a send completed or that an assertion passed.
 */
export type ManagedDenialReason =
  /** Action fields are malformed (ID, digest, method or target URL). */
  | 'action_invalid'
  /** No usable workload or operator identity was supplied. */
  | 'identity_unavailable'
  /** The gate itself is misconfigured (for example an out-of-range audit timeout). */
  | 'config_invalid'
  /** The execution ID was already claimed; a duplicate never grants a new send. */
  | 'already_attempted'
  /** The claim store failed, so the execution could not be reserved. */
  | 'claim_failed'
  /** No verified policy is available, or the policy source failed. */
  | 'policy_absent'
  /** The verified policy is malformed or has an ambiguous target record. */
  | 'policy_invalid'
  /** The verified policy has expired. */
  | 'policy_expired'
  /** The policy does not authorise this exact target and method. */
  | 'target_denied'
  /** The audit sink did not acknowledge the start event before the deadline. */
  | 'receipt_timeout'
  /** The audit sink adapter failed or returned an unusable answer. */
  | 'receipt_unconfirmed'
  /** The receipt does not match this execution, action, target, method or policy revision. */
  | 'receipt_mismatch'
  /** The receipt could not be durably associated with the run before sending. */
  | 'receipt_unrecorded'
  /** Policy changed (revision, scope, expiry) between authorisation and dispatch. */
  | 'policy_changed'
  /** The send was attempted but its completion is not evidenced. */
  | 'dispatch_unconfirmed';

export type ManagedResult<T> =
  | { readonly status: 'dispatched'; readonly value: T; readonly receiptId: string }
  | { readonly status: 'not_verified'; readonly reason: ManagedDenialReason }
  | {
      /**
       * The terminal audit event was not acknowledged. `outcome` still says whether
       * staging was reached, and `receiptId` links the run to its start receipt, so a
       * sent-but-unaudited run stays distinguishable from a denied one. Never a pass.
       */
      readonly status: 'not_verified';
      readonly reason: 'audit_terminal_incomplete';
      readonly outcome: ManagedOutcome;
      readonly receiptId: string;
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
    event: Start & { readonly outcome: ManagedOutcome },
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

class AuditDeadline extends Error {}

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
          reject(new AuditDeadline('Audit deadline exceeded'));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

type PolicyDecision =
  | { readonly allowed: true; readonly revision: string }
  | {
      readonly allowed: false;
      readonly reason: 'policy_absent' | 'policy_invalid' | 'policy_expired' | 'target_denied';
    };

function decide<T>(action: ManagedAction, deps: ManagedGateDeps<T>): PolicyDecision {
  try {
    const policy = deps.readVerifiedPolicy();
    if (!policy) return { allowed: false, reason: 'policy_absent' };
    const now = deps.now();
    if (
      !validId(policy.revision) ||
      !Number.isFinite(now) ||
      !Number.isFinite(policy.expiresAt) ||
      !Array.isArray(policy.stagingTargets)
    ) {
      return { allowed: false, reason: 'policy_invalid' };
    }
    if (policy.expiresAt <= now) return { allowed: false, reason: 'policy_expired' };
    const records = policy.stagingTargets.filter((target) => target.id === action.targetId);
    if (records.length > 1) return { allowed: false, reason: 'policy_invalid' };
    const target = records[0];
    if (
      target !== undefined &&
      target.url === action.url &&
      Array.isArray(target.methods) &&
      target.methods.includes(action.method)
    ) {
      return { allowed: true, revision: policy.revision };
    }
    return { allowed: false, reason: 'target_denied' };
  } catch {
    // Neither a policy source error nor a malformed runtime record grants access.
    return { allowed: false, reason: 'policy_absent' };
  }
}

export async function executeManagedStaging<T>(
  input: ManagedAction,
  deps: ManagedGateDeps<T>
): Promise<ManagedResult<T>> {
  // Pick the fields explicitly; never spread possibly credential-bearing input into audit.
  const { executionId, actionDigest, actorId, targetId, method, url } = input;
  if (
    ![executionId, targetId].every(validId) ||
    !/^[a-f0-9]{64}$/.test(actionDigest) ||
    (method !== 'GET' && method !== 'HEAD') ||
    !canonicalTarget(url)
  ) {
    return { status: 'not_verified', reason: 'action_invalid' };
  }
  if (!validId(actorId)) return { status: 'not_verified', reason: 'identity_unavailable' };
  // Validate configuration before claiming, so a misconfigured gate does not burn the ID.
  const timeout = deps.auditTimeoutMs;
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 30_000) {
    return { status: 'not_verified', reason: 'config_invalid' };
  }
  const action = Object.freeze({ executionId, actionDigest, actorId, targetId, method, url });
  const decision = decide(action, deps);
  if (!decision.allowed) return { status: 'not_verified', reason: decision.reason };
  const policyRevision = decision.revision;

  try {
    if (deps.claimExecution(executionId) !== true) {
      return { status: 'not_verified', reason: 'already_attempted' };
    }
  } catch {
    return { status: 'not_verified', reason: 'claim_failed' };
  }

  const event = Object.freeze({
    executionId,
    actionDigest,
    actorId,
    targetId,
    method,
    policyRevision,
  });

  let receipt: StartReceipt;
  try {
    receipt = await auditWithin(timeout, (signal) => deps.acknowledgeStart(event, signal));
  } catch (error) {
    return {
      status: 'not_verified',
      reason: error instanceof AuditDeadline ? 'receipt_timeout' : 'receipt_unconfirmed',
    };
  }
  let receiptId: string;
  try {
    if (
      typeof receipt !== 'object' ||
      receipt === null ||
      receipt.executionId !== executionId ||
      receipt.actionDigest !== actionDigest ||
      receipt.actorId !== actorId ||
      receipt.targetId !== targetId ||
      receipt.method !== method ||
      receipt.policyRevision !== policyRevision ||
      !validId(receipt.receiptId)
    ) {
      return { status: 'not_verified', reason: 'receipt_mismatch' };
    }
    receiptId = receipt.receiptId;
    const safeReceipt = Object.freeze({
      executionId,
      actionDigest,
      actorId,
      targetId,
      method,
      policyRevision,
      receiptId,
    });
    if (deps.recordReceipt(safeReceipt) !== true) {
      return { status: 'not_verified', reason: 'receipt_unrecorded' };
    }
  } catch {
    return { status: 'not_verified', reason: 'receipt_unrecorded' };
  }

  // Recheck against a clock read after the audit wait; any change requires a new decision.
  let result: ManagedResult<T>;
  let outcome: ManagedOutcome;
  const recheck = decide(action, deps);
  if (!recheck.allowed || recheck.revision !== policyRevision) {
    result = {
      status: 'not_verified',
      reason: recheck.allowed ? 'policy_changed' : recheck.reason,
    };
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
  const incomplete = {
    status: 'not_verified',
    reason: 'audit_terminal_incomplete',
    outcome,
    receiptId,
  } as const;
  try {
    if (
      (await auditWithin(timeout, (signal) =>
        deps.acknowledgeTerminal(Object.freeze({ ...event, outcome }), signal)
      )) !== true
    ) {
      return incomplete;
    }
  } catch {
    return incomplete;
  }
  return result;
}
