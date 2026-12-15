import { createHash } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalHttpObservation, parseHttpRegressionCase } from '@shared/regression/http-case';
import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  type HttpRegressionPlan,
  planHttpRegressionCase,
  publishHttpRegressionCase,
  SaveHttpRegressionSchema,
} from '../storage/http-regression-case';

const allowed = async (path: string) => path;
const input = (collectionDirectory: string) => ({
  collectionDirectory,
  requestPath: ['Orders', 'Read order'],
  observedStatus: 500,
  expectedStatus: 200,
});

let root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'restura-case-')));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function repoWithCollection(repo: string, ...collectionParts: string[]) {
  const collection = join(repo, ...collectionParts);
  await mkdir(collection, { recursive: true });
  await mkdir(join(repo, '.git'), { recursive: true });
  await writeFile(join(collection, 'opencollection.yml'), 'do not copy');
  return collection;
}

async function plan(collection: string, changes: Partial<ReturnType<typeof input>> = {}) {
  const planned = await planHttpRegressionCase({ ...input(collection), ...changes }, allowed);
  if (!planned.ok) throw new Error(planned.reason);
  return planned.plan;
}

test('writes only a digest-verified status case beside the collection', async () => {
  const collection = await repoWithCollection(root, 'api', 'collection');
  const planned = await plan(collection);
  expect(planned.file).toMatch(/^api\/restura-regressions\/[a-f0-9]{64}\.json$/);
  expect(await publishHttpRegressionCase(planned)).toEqual({
    ok: true,
    outcome: 'written',
    file: planned.file,
  });
  // A new receipt for the same observation is a duplicate, not a second file.
  expect(await publishHttpRegressionCase(await plan(collection))).toEqual({
    ok: true,
    outcome: 'duplicate',
    file: planned.file,
  });
  const artifacts = join(root, 'api', 'restura-regressions');
  expect(await readdir(artifacts)).toEqual([planned.file.split('/').at(-1)]);
  const json = await readFile(planned.target, 'utf8');
  const data = parseHttpRegressionCase(JSON.parse(json));
  if (!data.ok) throw new Error(data.reason);
  expect(data.value.observation.selections).toEqual([{ id: 'status', kind: 'status', value: 500 }]);
  expect(data.value.assertions).toEqual([{ selectionId: 'status', equals: 200 }]);
  expect(data.value.observationDigest).toBe(
    createHash('sha256').update(canonicalHttpObservation(data.value.observation)).digest('hex')
  );
  expect(json).not.toContain('do not copy');
  expect(json).not.toContain(root);
});

test('derives the same IDs and file from repository-relative locations on any machine', async () => {
  const first = await plan(await repoWithCollection(join(root, 'alice'), 'api', 'collection'));
  const second = await plan(
    await repoWithCollection(join(root, 'bob', 'src'), 'api', 'collection')
  );
  expect(second.file).toBe(first.file);
  expect(second.contents.equals(first.contents)).toBe(true);
  const ids = JSON.parse(first.contents.toString('utf8'));
  for (const key of ['caseId', 'collectionId', 'requestId']) {
    expect(ids[key]).toMatch(/^[a-f0-9]{64}$/);
  }
  // A different request, collection folder or expectation is a different case.
  const otherRequest = await plan(join(root, 'alice', 'api', 'collection'), {
    requestPath: ['Orders', 'List orders'],
  });
  expect(otherRequest.file).not.toBe(first.file);
  const otherCollection = await plan(
    await repoWithCollection(join(root, 'alice'), 'billing', 'collection')
  );
  expect(JSON.parse(otherCollection.contents.toString('utf8')).collectionId).not.toBe(
    ids.collectionId
  );
});

test('finds the repository above a nested collection and saves beside the collection', async () => {
  const collection = await repoWithCollection(root, 'services', 'orders', 'collection');
  expect((await plan(collection)).file).toMatch(/^services\/orders\/restura-regressions\//);
});

test('accepts a worktree or submodule whose .git is a file', async () => {
  const collection = join(root, 'collection');
  await mkdir(collection);
  await writeFile(join(root, '.git'), 'gitdir: elsewhere');
  await writeFile(join(collection, 'opencollection.yaml'), 'synthetic');
  expect((await plan(collection)).file).toMatch(/^restura-regressions\//);
});

test.each([
  [
    'collection-is-repository-root',
    async () => {
      const collection = await repoWithCollection(root, 'collection');
      await mkdir(join(collection, '.git'));
      return collection;
    },
  ],
  [
    'not-a-repository',
    async () => {
      const collection = join(root, 'collection');
      await mkdir(collection);
      await writeFile(join(collection, 'opencollection.yml'), 'synthetic');
      return collection;
    },
  ],
  [
    'not-an-opencollection',
    async () => {
      const collection = join(root, 'collection');
      await mkdir(join(root, '.git'), { recursive: true });
      await mkdir(collection);
      return collection;
    },
  ],
])('refuses with %s and writes nothing', async (reason, setup) => {
  const collection = await setup();
  expect(await planHttpRegressionCase(input(collection), allowed)).toEqual({ ok: false, reason });
  expect(await readdir(root)).not.toContain('restura-regressions');
});

test('refuses a folder the scoped write policy rejects', async () => {
  const collection = await repoWithCollection(root, 'collection');
  expect(await planHttpRegressionCase(input(collection), async () => null)).toEqual({
    ok: false,
    reason: 'unsafe-destination',
  });
});

test('never overwrites a different case that already uses the file name', async () => {
  const planned = await plan(await repoWithCollection(root, 'collection'));
  await mkdir(planned.directory);
  await writeFile(planned.target, '{"edited":true}\n');
  expect(await publishHttpRegressionCase(planned)).toEqual({
    ok: false,
    reason: 'different-case-exists',
  });
  expect(await readFile(planned.target, 'utf8')).toBe('{"edited":true}\n');
  expect((await readdir(planned.directory)).filter((name) => name.endsWith('.pending'))).toEqual(
    []
  );
});

test('removes temporary files an interrupted save left behind, but not recent ones', async () => {
  const planned: HttpRegressionPlan = await plan(await repoWithCollection(root, 'collection'));
  await mkdir(planned.directory);
  const stale = join(planned.directory, '.00000000-0000-4000-8000-000000000000.pending');
  const recent = join(planned.directory, '.11111111-1111-4111-8111-111111111111.pending');
  await writeFile(stale, 'partial');
  await writeFile(recent, 'in progress');
  const old = new Date(Date.now() - 60 * 60_000);
  await utimes(stale, old, old);
  await publishHttpRegressionCase(planned);
  const names = await readdir(planned.directory);
  expect(names).not.toContain('.00000000-0000-4000-8000-000000000000.pending');
  expect(names).toContain('.11111111-1111-4111-8111-111111111111.pending');
});

test('takes only the status pair and a request path from the renderer', () => {
  const valid = {
    collectionDirectory: '/repo/collection',
    requestPath: ['Read order'],
    token: '82a2037d-019a-4664-bf5b-262c4083b342',
    expectedStatus: 200,
  };
  expect(SaveHttpRegressionSchema.safeParse(valid).success).toBe(true);
  for (const extra of [{ body: 'secret' }, { collectionId: 'x' }, { requestPath: [] }]) {
    expect(SaveHttpRegressionSchema.safeParse({ ...valid, ...extra }).success).toBe(false);
  }
});

test.skipIf(process.platform === 'win32')('refuses a redirected destination folder', async () => {
  const collection = await repoWithCollection(root, 'collection');
  const elsewhere = join(root, 'elsewhere');
  const destination = join(root, 'restura-regressions');
  await mkdir(elsewhere);
  await symlink(elsewhere, destination);
  expect(
    await planHttpRegressionCase(input(collection), async (path) =>
      path === destination ? elsewhere : path
    )
  ).toEqual({ ok: false, reason: 'unsafe-destination' });
  expect(await readdir(elsewhere)).toEqual([]);
});
