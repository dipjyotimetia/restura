import type { Command } from 'commander';
import { formatMigrationMarkdown, inspectPostmanMigration } from '../runner/migrationPreflight.js';

export function registerMigrationCommand(program: Command): void {
  program
    .command('migration')
    .description('Inspect local collection migration compatibility without sending requests')
    .command('inspect <source>')
    .description('Inspect a relative Postman file, folder or archive')
    .option('--format <format>', 'Output: json or markdown', 'json')
    .option('--strict', 'Exit non-zero unless migration is verified')
    .action(async (source: string, opts: { format: string; strict?: boolean }) => {
      if (opts.format !== 'json' && opts.format !== 'markdown') {
        process.stderr.write('[restura] expected --format json or markdown\n');
        process.exitCode = 2;
        return;
      }
      try {
        const report = await inspectPostmanMigration(source);
        process.stdout.write(
          opts.format === 'markdown'
            ? formatMigrationMarkdown(report)
            : `${JSON.stringify(report, null, 2)}\n`
        );
        // This first slice has no baseline execution. Strict mode never marks
        // static candidates, unsupported items or zero checks as verified.
        if (opts.strict) process.exitCode = report.verdict === 'blocked' ? 1 : 2;
      } catch {
        // Parser text can quote attacker-controlled input or an absolute path.
        process.stderr.write(
          '[restura] expected a valid local Postman file, folder or archive without symlinks\n'
        );
        process.exitCode = 2;
      }
    });
}
