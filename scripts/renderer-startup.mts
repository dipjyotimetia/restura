import { gzipSync } from 'node:zlib';
import type { Plugin } from 'vite';

/**
 * Measure emitted JavaScript reachable via static imports only. Each chunk
 * is compressed separately, like a separate response. Dynamic imports, CSS,
 * fonts and timings are intentionally outside this build-time report.
 */
export function measureRendererStartup(
  chunks: ReadonlyMap<string, { imports: readonly string[]; code: string }>,
  entry: string
) {
  if (!chunks.has(entry)) throw new Error('Missing renderer entry chunk');
  const seen = new Set<string>();
  const pending = [entry];
  let rawBytes = 0;
  let gzipBytes = 0;
  while (pending.length > 0) {
    const name = pending.pop();
    if (name === undefined || seen.has(name)) continue;
    const chunk = chunks.get(name);
    // Ignore imports not emitted in this bundle, e.g. platform externals.
    if (!chunk) continue;
    seen.add(name);
    rawBytes += Buffer.byteLength(chunk.code);
    gzipBytes += gzipSync(chunk.code).byteLength;
    pending.push(...chunk.imports);
  }
  return { chunks: seen.size, rawBytes, gzipBytes };
}

export function rendererStartupReport(): Plugin {
  return {
    name: 'restura-renderer-startup-report',
    apply: 'build',
    generateBundle(_options, bundle) {
      const chunks = Object.values(bundle).filter((output) => output.type === 'chunk');
      // Match only the browser HTML entry, not the Cloudflare Worker or any
      // Worker's JS entry, which can be generated in the same Vite invocation.
      const entry = chunks.find(
        (chunk) => chunk.isEntry && chunk.facadeModuleId?.endsWith('/index.html')
      );
      if (!entry) return;
      const startup = measureRendererStartup(
        new Map(chunks.map((chunk) => [chunk.fileName, chunk])),
        entry.fileName
      );
      console.info(
        `Renderer startup JS (static imports): ${startup.chunks} chunks, ` +
          `${startup.rawBytes} bytes raw, ${startup.gzipBytes} bytes gzip`
      );
    },
  };
}
