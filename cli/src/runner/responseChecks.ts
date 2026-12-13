import { formatViolations } from '@shared/contracts/check';
import type { AssertionResult, RequestRunResult } from '../reporters/types.js';
import type { LoadedRequest } from './collectionLoader.js';
import { type CliContract, checkOutcomeContract } from './contract.js';
import { formatSchemaDrift } from './executors/grpc-drift.js';
import type { ExecuteOutcome } from './executors/types.js';

export interface ResponseChecks {
  /** Failed checks, as assertions appended after the script's own. */
  assertions: AssertionResult[];
  /** A check failed: the request fails whatever its scripts said. */
  failed: boolean;
  fields: Pick<RequestRunResult, 'contract' | 'schemaDrift'>;
}

/**
 * The run's checks on a response beyond its scripts: the OpenAPI contract the
 * collection attaches, and gRPC schema drift (`--fail-on-schema-drift`, #1100,
 * computed by the executor). Each only ever adds a failure: a pass never
 * rescues a failed verdict.
 */
export async function responseChecks(
  contract: CliContract | undefined,
  item: LoadedRequest,
  outcome: ExecuteOutcome
): Promise<ResponseChecks> {
  const assertions: AssertionResult[] = [];
  const contractCheck = contract
    ? await checkOutcomeContract(contract, item, outcome).catch(
        (err: unknown): RequestRunResult['contract'] => ({
          status: 'skipped',
          violations: [],
          reason: `Contract check failed: ${err instanceof Error ? err.message : String(err)}`,
        })
      )
    : undefined;
  const contractFailed = contractCheck?.status === 'fail';
  if (contractCheck && contractFailed) {
    assertions.push({
      name: `Contract: ${contractCheck.operationId ?? 'response'}`,
      passed: false,
      error: formatViolations(contractCheck.violations),
    });
  }
  const drift = outcome.schemaDrift;
  const driftFailed = drift !== undefined && drift.status !== 'pass';
  if (drift && driftFailed) {
    assertions.push({ name: 'Schema drift', passed: false, error: formatSchemaDrift(drift) });
  }
  return {
    assertions,
    failed: contractFailed || driftFailed,
    fields: {
      ...(contractCheck ? { contract: contractCheck } : {}),
      ...(drift ? { schemaDrift: drift } : {}),
    },
  };
}
