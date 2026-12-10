import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { OwsBindings, OwsLayout } from '../../bindings';
import type { OwsWorkflow } from '../../workflow-profile';
import { owsArtifactRelativePaths, saveOwsWorkflowArtifact } from '../workspace';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function root() {
  const dir = await mkdtemp(join(tmpdir(), 'restura-ows-layout-'));
  roots.push(dir);
  return dir;
}

const workflow: OwsWorkflow = {
  document: { dsl: '1.0.3', namespace: 'restura', name: 'layout', version: '1.0.0' },
  do: [{ seed: { set: { source: 'workspace' } } }],
};
const bindings: OwsBindings = { version: 1, tasks: {} };

const save = async (layout: unknown) =>
  saveOwsWorkflowArtifact(await root(), 'layout', workflow, bindings, layout as OwsLayout);

describe('OWS layout validation on save', () => {
  it('accepts a layout with a valid viewport', async () => {
    await expect(
      save({
        version: 1,
        nodes: { '/do/0/seed': { x: 1, y: 2 } },
        viewport: { x: 0, y: 0, zoom: 1 },
      })
    ).resolves.toHaveProperty(['workflows/layout/layout.restura.json']);
  });

  it.each([
    ['not an object', null],
    ['an array', []],
    ['a wrong version', { version: 2, nodes: {} }],
    ['nodes not a record', { version: 1, nodes: [] }],
    ['an unknown top-level key', { version: 1, nodes: {}, extra: true }],
  ])('refuses %s', async (_label, layout) => {
    await expect(save(layout)).rejects.toThrow('Invalid OWS layout artifact.');
  });

  it.each([
    ['not an object', 5],
    ['a non-finite x', { x: Number.NaN, y: 0, zoom: 1 }],
    ['a missing y', { x: 0, zoom: 1 }],
    ['a missing zoom', { x: 0, y: 0 }],
    ['a zero zoom', { x: 0, y: 0, zoom: 0 }],
    ['an unknown key', { x: 0, y: 0, zoom: 1, rotate: 1 }],
  ])('refuses a viewport with %s', async (_label, viewport) => {
    await expect(save({ version: 1, nodes: {}, viewport })).rejects.toThrow(
      'OWS layout viewport is invalid.'
    );
  });

  it('refuses a position for a task path that does not exist', async () => {
    await expect(save({ version: 1, nodes: { '/do/1/ghost': { x: 0, y: 0 } } })).rejects.toThrow(
      'OWS layout task path does not exist: /do/1/ghost'
    );
  });

  it.each([
    ['not an object', 'here'],
    ['a non-finite x', { x: Number.POSITIVE_INFINITY, y: 0 }],
    ['a missing y', { x: 0 }],
    ['an unknown key', { x: 0, y: 0, z: 0 }],
  ])('refuses a position with %s', async (_label, position) => {
    await expect(save({ version: 1, nodes: { '/do/0/seed': position } })).rejects.toThrow(
      'OWS layout position is invalid: /do/0/seed'
    );
  });

  it('refuses a non-portable workflow id', async () => {
    await expect(
      saveOwsWorkflowArtifact(await root(), 'Not Portable', workflow, bindings, {
        version: 1,
        nodes: {},
      })
    ).rejects.toThrow('portable lowercase identifier');
    expect(() => owsArtifactRelativePaths('con')).toThrow('portable lowercase identifier');
  });

  it('accepts positions for nested do, try and catch tasks', async () => {
    const nested = {
      ...workflow,
      do: [
        { group: { do: [{ inner: { set: { v: 1 } } }] } },
        {
          guard: {
            try: [{ risky: { set: { v: 3 } } }],
            catch: { do: [{ recover: { set: { v: 4 } } }] },
          },
        },
      ],
    } as unknown as OwsWorkflow;
    const layout = {
      version: 1,
      nodes: {
        '/do/0/group/do/0/inner': { x: 0, y: 0 },
        '/do/1/guard/try/0/risky': { x: 0, y: 0 },
        '/do/1/guard/catch/do/0/recover': { x: 0, y: 0 },
      },
    } as OwsLayout;
    await expect(
      saveOwsWorkflowArtifact(await root(), 'nested', nested, bindings, layout)
    ).resolves.toBeTypeOf('object');
  });
});
