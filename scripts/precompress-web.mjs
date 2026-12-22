#!/usr/bin/env node
/**
 * Write `.br` and `.gz` copies next to the text assets in `dist/web`, for the
 * self-host Node server (worker/middleware/staticCache.ts serves them). Runs in
 * the Docker web build only: Cloudflare Pages compresses at the edge, and the
 * desktop app reads its files from disk.
 */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';

const COMPRESSIBLE = /\.(?:js|css|html|svg|json|xml|txt|wasm|ttf)$/;
/** Below this a compressed copy saves less than one network packet. */
const MIN_BYTES = 1024;
const PARALLEL = 8;

const brotli = promisify(brotliCompress);
const gz = promisify(gzip);

async function compressFile(file) {
  const data = await readFile(file);
  if (data.length < MIN_BYTES) return null;
  const [br, zipped] = await Promise.all([
    brotli(data, {
      params: {
        [constants.BROTLI_PARAM_QUALITY]: 10,
        [constants.BROTLI_PARAM_SIZE_HINT]: data.length,
      },
    }),
    gz(data, { level: 9 }),
  ]);
  if (br.length < data.length) await writeFile(`${file}.br`, br);
  if (zipped.length < data.length) await writeFile(`${file}.gz`, zipped);
  return { raw: data.length, br: br.length };
}

export async function precompress(root) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const queue = entries
    .filter((e) => e.isFile() && COMPRESSIBLE.test(e.name))
    .map((e) => path.join(e.parentPath, e.name));
  const total = { files: 0, raw: 0, br: 0 };
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      for (let file = queue.pop(); file; file = queue.pop()) {
        const result = await compressFile(file);
        if (!result) continue;
        total.files += 1;
        total.raw += result.raw;
        total.br += result.br;
      }
    })
  );
  return total;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(process.argv[2] ?? 'dist/web');
  const { files, raw, br } = await precompress(root);
  const mb = (n) => `${(n / 1e6).toFixed(1)} MB`;
  console.log(`precompressed ${files} files: ${mb(raw)} to ${mb(br)} (brotli)`);
}
