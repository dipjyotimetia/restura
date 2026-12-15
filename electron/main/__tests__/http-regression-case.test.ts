import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalHttpObservation, parseHttpRegressionCase } from '@shared/regression/http-case';
import { expect, test } from 'vitest';
import {
  type SaveHttpRegressionInput,
  SaveHttpRegressionSchema,
  saveHttpRegressionCase,
} from '../storage/http-regression-case';

const request = (
  collectionDirectory: string
): SaveHttpRegressionInput & { observedStatus: number } => ({
  collectionDirectory,
  collectionId: '82a2037d-019a-4664-bf5b-262c4083b342',
  requestId: '25dffc35-0d38-45ed-af54-d7c73a54cad4',
  observedStatus: 500,
  token: '82a2037d-019a-4664-bf5b-262c4083b342',
  expectedStatus: 200,
});

test('writes only a digest-verified status case beside the collection', async () => {
  const root = await mkdtemp(join(tmpdir(), 'restura-case-'));
  try {
    const source = join(root, 'collection');
    await mkdir(source);
    await mkdir(join(root, '.git'));
    await writeFile(join(source, 'opencollection.yml'), 'do not copy');
    const allowed = async (path: string) => path;
    const result = await saveHttpRegressionCase(request(source), allowed);
    expect(
      await saveHttpRegressionCase(
        {
          ...request(source),
          token: '7774717f-5201-4774-8bd0-71a90899446b',
        },
        allowed
      )
    ).toEqual({
      ...result,
      outcome: 'duplicate',
    });
    expect(result?.fileName).toMatch(/^[a-f0-9-]+\.json$/);
    const artifacts = join(root, 'restura-regressions');
    expect(await readdir(artifacts)).toEqual([result?.fileName]);
    const json = await readFile(join(artifacts, result?.fileName ?? 'missing'), 'utf8');
    const data = parseHttpRegressionCase(JSON.parse(json));
    expect(data.ok).toBe(true);
    if (!data.ok) throw new Error(data.reason);
    expect(data.value.observation.selections).toEqual([
      { id: 'status', kind: 'status', value: 500 },
    ]);
    expect(data.value.assertions).toEqual([{ selectionId: 'status', equals: 200 }]);
    expect(data.value.observationDigest).toBe(
      createHash('sha256').update(canonicalHttpObservation(data.value.observation)).digest('hex')
    );
    expect(json).not.toContain('do not copy');
    expect(SaveHttpRegressionSchema.safeParse({ ...request(source), body: 'secret' }).success).toBe(
      false
    );
    expect(await saveHttpRegressionCase(request(source), async () => null)).toBeNull();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === 'win32')('refuses a redirected destination folder', async () => {
  const root = await mkdtemp(join(tmpdir(), 'restura-case-'));
  try {
    const source = join(root, 'collection');
    const elsewhere = join(root, 'elsewhere');
    const destination = join(root, 'restura-regressions');
    await Promise.all([mkdir(source), mkdir(elsewhere), mkdir(join(root, '.git'))]);
    await writeFile(join(source, 'opencollection.yml'), 'synthetic');
    await symlink(elsewhere, destination);
    expect(
      await saveHttpRegressionCase(request(source), async (path) =>
        path === destination ? elsewhere : path
      )
    ).toBeNull();
    expect(await readdir(elsewhere)).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
