import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/**
 * Write a report file, creating its parent directory first. A missing
 * `reports/` directory must not throw away a finished run (or a paid model
 * run) at the last step.
 */
export async function writeReportFile(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, 'utf8');
}
