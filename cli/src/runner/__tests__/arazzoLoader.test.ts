import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadArazzoFile } from '../arazzoLoader';

const OPENAPI = 'openapi: 3.0.0\ninfo: { title: t, version: "1" }\npaths: {}\n';

function workspace(sourceUrl: string) {
  const root = mkdtempSync(join(tmpdir(), 'arazzo-loader-'));
  const docDir = join(root, 'doc');
  mkdirSync(docDir);
  writeFileSync(join(root, 'outside.yaml'), OPENAPI);
  writeFileSync(join(docDir, 'inside.yaml'), OPENAPI);
  const file = join(docDir, 'flow.arazzo.yaml');
  writeFileSync(
    file,
    `arazzo: 1.0.1\ninfo: { title: t, version: "1" }\nsourceDescriptions:\n  - { name: api, url: ${JSON.stringify(sourceUrl)}, type: openapi }\nworkflows: []\n`
  );
  return { root, docDir, file };
}

const noFetch = { fetchText: async () => '' };

describe('loadArazzoFile source confinement', () => {
  it('loads a source inside the document folder', async () => {
    const { file } = workspace('./inside.yaml');
    const loaded = await loadArazzoFile(file, noFetch);
    expect(loaded.issues).toEqual([]);
    expect(loaded.sources.api?.type).toBe('openapi');
  });

  it('refuses ../ and absolute paths a document names, and symlinks that leave the folder', async () => {
    for (const url of ['../outside.yaml']) {
      const { file } = workspace(url);
      const loaded = await loadArazzoFile(file, noFetch);
      expect(loaded.sources.api).toBeUndefined();
      expect(loaded.issues[0]?.message).toMatch(/outside the Arazzo document's folder/);
    }
    const abs = workspace('placeholder');
    const absolute = workspace(join(abs.root, 'outside.yaml'));
    expect((await loadArazzoFile(absolute.file, noFetch)).issues[0]?.message).toMatch(/outside/);

    const linked = workspace('./link.yaml');
    symlinkSync(join(linked.root, 'outside.yaml'), join(linked.docDir, 'link.yaml'));
    expect((await loadArazzoFile(linked.file, noFetch)).issues[0]?.message).toMatch(/outside/);
  });

  it('lets a --source override point anywhere', async () => {
    const { file, root } = workspace('../outside.yaml');
    const loaded = await loadArazzoFile(file, {
      ...noFetch,
      sourceOverrides: { api: join(root, 'outside.yaml') },
    });
    expect(loaded.issues).toEqual([]);
  });
});
