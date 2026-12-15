import type { Command } from 'commander';
import { inspectPostmanMigration } from '../runner/migrationInput.js';
import {
  formatMigrationMarkdown,
  MigrationInputError,
  type MigrationInputErrorReport,
  type MigrationPreflightReport,
  toInputErrorReport,
} from '../runner/migrationPreflight.js';

interface InspectOptions {
  format: string;
  exclusions?: string;
  strict?: boolean;
}

/** Exit codes under `--strict`; invalid input exits 3 with or without it. */
const EXIT = { blocked: 1, notVerified: 2, invalidInput: 3 } as const;

function write(report: MigrationPreflightReport | MigrationInputErrorReport, format: string) {
  process.stdout.write(
    format === 'markdown' ? formatMigrationMarkdown(report) : `${JSON.stringify(report, null, 2)}\n`
  );
}

export function registerMigrationCommand(program: Command): void {
  program
    .command('migration')
    .description('Inspect local collection migration compatibility without sending requests')
    .command('inspect <source>')
    .description('Inspect a relative Postman file, folder or archive')
    .option('--format <format>', 'Output: json or markdown', 'json')
    .option('--exclusions <file>', 'Relative JSON file of approved exclusions')
    .option('--strict', 'Exit non-zero unless migration is verified')
    .action(async (source: string, opts: InspectOptions) => {
      if (opts.format !== 'json' && opts.format !== 'markdown') {
        process.stderr.write('[restura] expected --format json or markdown\n');
        process.exitCode = 2;
        return;
      }
      let report: MigrationPreflightReport;
      try {
        report = await inspectPostmanMigration(source, opts.exclusions);
      } catch (error) {
        if (!(error instanceof MigrationInputError)) {
          // Never echo the error: its text can quote the input or an absolute path.
          process.stderr.write('[restura] migration inspect failed with an internal error\n');
          process.exitCode = 2;
          return;
        }
        // Corrupt, oversized, linked or refused input is not a migration verdict.
        write(toInputErrorReport(error), opts.format);
        process.stderr.write(`[restura] migration ${error.input} refused: ${error.code}\n`);
        process.exitCode = EXIT.invalidInput;
        return;
      }
      write(report, opts.format);
      // This first slice has no baseline execution. Strict mode never marks
      // static candidates, unsupported items or zero checks as verified.
      if (opts.strict) {
        process.exitCode = report.verdict === 'blocked' ? EXIT.blocked : EXIT.notVerified;
      }
    });
}
