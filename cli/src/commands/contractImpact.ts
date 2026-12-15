import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import {
  compareOpenApiImpact,
  IMPACT_MAX_BYTES,
  type ImpactReport,
} from '@shared/contracts/impact';
import type { Command } from 'commander';

async function readLocal(input: string): Promise<string> {
  if (isAbsolute(input) || input.includes(':') || input.split(/[\\/]/).includes('..')) {
    throw new Error('invalid input path');
  }
  const root = await realpath('.');
  const path = resolve(root, input);
  const canonical = await realpath(path);
  if (canonical !== path || relative(root, canonical).startsWith('..')) {
    throw new Error('input must be local to the working directory');
  }
  const file = await open(
    canonical,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > IMPACT_MAX_BYTES) throw new Error('invalid input file');
    const bytes = Buffer.alloc(IMPACT_MAX_BYTES + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > IMPACT_MAX_BYTES) throw new Error('input too large');
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, offset));
  } finally {
    await file.close();
  }
}

function renderReport(report: ImpactReport, format: string): string {
  if (format === 'json') return JSON.stringify(report, null, 2);
  return [
    '# OpenAPI contract impact (advisory)',
    '',
    `Base: ${report.base} · Head: ${report.head}`,
    `Status: ${report.status}${report.reason ? ` (${report.reason})` : ''}`,
    '',
    '| Operation | Change | Coverage | Case IDs | Reason |',
    '| --- | --- | --- | --- | --- |',
    ...report.findings.map(
      (row) =>
        '| ' +
        [row.operation, row.change, row.coverage, row.caseIds.join(', '), row.reason ?? ''].join(
          ' | '
        ) +
        ' |'
    ),
  ].join('\n');
}

export function registerContractImpactCommand(program: Command): void {
  program
    .command('contract-impact')
    .description(
      'Report advisory OpenAPI structural changes from local snapshots without executing checks'
    )
    .requiredOption('--before <file>', 'Base OpenAPI snapshot')
    .requiredOption('--after <file>', 'Head OpenAPI snapshot')
    .requiredOption('--map <file>', 'JSON mapping from operationId to case ID arrays')
    .requiredOption('--base <sha>', 'Pinned base revision supplied by the caller')
    .requiredOption('--head <sha>', 'Pinned head revision supplied by the caller')
    .option('--format <format>', 'json or markdown', 'json')
    .action(
      async (opts: {
        before: string;
        after: string;
        map: string;
        base: string;
        head: string;
        format: string;
      }) => {
        if (!['json', 'markdown'].includes(opts.format)) {
          process.stderr.write('contract-impact: expected json or markdown format\n');
          process.exitCode = 2;
          return;
        }
        const sha = /^[0-9a-f]{40}$/;
        if (!sha.test(opts.base) || !sha.test(opts.head)) {
          process.stderr.write('contract-impact: expected full Git SHAs\n');
          process.exitCode = 2;
          return;
        }
        try {
          const [before, after, map] = await Promise.all([
            readLocal(opts.before),
            readLocal(opts.after),
            readLocal(opts.map),
          ]);
          const report = compareOpenApiImpact(before, after, map, opts.base, opts.head);
          process.stdout.write(`${renderReport(report, opts.format)}\n`);
          if (report.status === 'not-verified') process.exitCode = 2;
        } catch {
          process.stdout.write(
            `${renderReport(
              {
                schemaVersion: 1,
                base: opts.base,
                head: opts.head,
                status: 'not-verified',
                findings: [],
              },
              opts.format
            )}\n`
          );
          process.exitCode = 2;
        }
      }
    );
}
