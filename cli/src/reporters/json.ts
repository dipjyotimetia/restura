import { redactRunResult } from './redact.js';
import { type Reporter, RUN_RESULT_SCHEMA_VERSION, type RunResult } from './types.js';
import { writeReportFile } from './writeReportFile.js';

/**
 * Writes the RunResult as pretty-printed JSON to a file. Useful for
 * downstream tooling, archival, or piping into custom reporting. Requests are
 * reported as a redacted projection (`redact.ts`): no auth secrets, headers or
 * bodies reach the artifact. The top-level `schemaVersion` is the output
 * contract version (docs/cli/run-result.schema.json).
 */
export class JsonReporter implements Reporter {
  private readonly outputPath: string;

  constructor(outputPath: string) {
    this.outputPath = outputPath;
  }

  async onEnd(result: RunResult): Promise<void> {
    const output = { schemaVersion: RUN_RESULT_SCHEMA_VERSION, ...redactRunResult(result) };
    await writeReportFile(this.outputPath, JSON.stringify(output, null, 2));
  }
}
