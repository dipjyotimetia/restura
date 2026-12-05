import type { ContractCheck } from '@shared/contracts/check';
import { CheckCircle2, MinusCircle, XCircle } from 'lucide-react';

interface ResponseContractPanelProps {
  /** Result of validating the response against the attached OpenAPI spec. */
  check: ContractCheck;
}

/** Pass badge or violation list (JSON path + message) for the latest send. */
export function ResponseContractPanel({ check }: ResponseContractPanelProps) {
  const operation = check.operationId ? (
    <>
      {' '}
      against <code className="font-mono">{check.operationId}</code>
    </>
  ) : null;

  if (check.status === 'skipped') {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-1 text-center px-6">
        <MinusCircle className="h-4 w-4 text-sp-dim" aria-hidden="true" />
        <p className="text-sp-12 text-sp-text">Contract not checked</p>
        <p className="text-sp-12 text-sp-dim">{check.reason}</p>
      </div>
    );
  }

  if (check.status === 'pass') {
    return (
      <div className="h-full overflow-auto p-3">
        <p className="flex items-center gap-2 text-sp-12 text-sp-text" role="status">
          <CheckCircle2 className="h-4 w-4 text-[var(--color-success)]" aria-hidden="true" />
          Response matches the contract{operation}
        </p>
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto p-3 space-y-3">
      <p className="text-sp-12 text-sp-muted" role="alert">
        {check.violations.length} contract violation{check.violations.length === 1 ? '' : 's'}
        {operation}
      </p>
      <ul className="space-y-1">
        {check.violations.map((v) => (
          <li
            key={`${v.path}|${v.keyword ?? ''}|${v.message}`}
            className="flex items-start gap-2 rounded-sp-btn px-2 py-1.5 hover:bg-[var(--sp-hover-bg)]"
          >
            <XCircle
              className="h-4 w-4 shrink-0 mt-px text-[var(--color-danger)]"
              aria-label="Violation"
            />
            <div className="min-w-0">
              <p className="text-sp-12 font-mono text-sp-text break-words">{v.path || '/'}</p>
              <p className="text-sp-12 text-sp-muted break-words">{v.message}</p>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
