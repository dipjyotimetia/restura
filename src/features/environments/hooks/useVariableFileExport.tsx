import { type ReactNode, useCallback, useState } from 'react';
import { toast } from 'sonner';
import { InlineStep } from '@/components/shared/InlineStep';
import { Button } from '@/components/ui/button';
import { downloadJSON } from '@/features/collections/lib/exporters';
import { plural } from '@/lib/shared/plural';
import type { Environment } from '@/types';
import {
  countVariableExportSecrets,
  environmentExportRows,
  exportPostmanEnvironment,
  exportPostmanGlobals,
  globalsExportRows,
  postmanVariableFileName,
  type VariableExportResult,
} from '../lib/postmanEnvironmentExport';

interface Pending {
  secretCount: number;
  run: (includeSecrets: boolean) => void;
}

function list(keys: readonly string[]): string {
  return keys.length > 3
    ? `${keys.slice(0, 3).join(', ')} and ${keys.length - 3} more`
    : keys.join(', ');
}

function save(result: VariableExportResult, name: string, scope: 'environment' | 'globals') {
  const fileName = postmanVariableFileName(name, scope);
  downloadJSON(result.file, fileName);
  toast.success(`Exported ${fileName}`);
  if (result.emptyHandleKeys.length > 0) {
    toast.info(
      `Keychain secrets were exported empty (fill them in after import): ${list(result.emptyHandleKeys)}`
    );
  }
  if (result.privateKeys.length > 0) {
    toast.info(`Private variables were left out: ${list(result.privateKeys)}`);
  }
}

/**
 * Export an environment or the workspace globals as a Postman variable file.
 * When the file would carry plaintext credentials, a step in the environments
 * dialog asks first, and "Export without secrets" is the default (#916).
 */
export function useVariableFileExport(): {
  exportEnvironment: (environment: Environment, environments: readonly Environment[]) => void;
  exportGlobals: (vars: Record<string, string>) => void;
  /** The question to show in the dialog, or null. */
  secretsStep: ReactNode;
} {
  const [pending, setPending] = useState<Pending | null>(null);

  const start = useCallback((secretCount: number, run: Pending['run']) => {
    if (secretCount > 0) setPending({ secretCount, run });
    else run(false);
  }, []);

  const exportEnvironment = useCallback(
    (environment: Environment, environments: readonly Environment[]) =>
      start(countVariableExportSecrets(environmentExportRows(environment, environments)), (inc) =>
        save(
          exportPostmanEnvironment(environment, environments, { includeSecrets: inc }),
          environment.name,
          'environment'
        )
      ),
    [start]
  );

  const exportGlobals = useCallback(
    (vars: Record<string, string>) =>
      start(countVariableExportSecrets(globalsExportRows(vars)), (inc) =>
        save(exportPostmanGlobals(vars, { includeSecrets: inc }), 'Globals', 'globals')
      ),
    [start]
  );

  const cancel = () => setPending(null);
  const answer = (includeSecrets: boolean) => {
    setPending(null);
    pending?.run(includeSecrets);
  };
  const secretsStep = pending ? (
    <InlineStep label="This export contains secrets" onCancel={cancel}>
      <div className="space-y-0.5">
        <p className="text-sp-13 font-medium text-sp-text">This export contains secrets</p>
        <p>
          {plural(pending.secretCount, 'secret')} (tokens, passwords, API keys) can be read by
          anyone who gets the file. Without them, every variable is kept and the values are blank.
        </p>
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={cancel}>
          Cancel
        </Button>
        <Button variant="outline" size="sm" onClick={() => answer(true)}>
          Export with secrets
        </Button>
        <Button size="sm" onClick={() => answer(false)}>
          Export without secrets
        </Button>
      </div>
    </InlineStep>
  ) : null;

  return { exportEnvironment, exportGlobals, secretsStep };
}
