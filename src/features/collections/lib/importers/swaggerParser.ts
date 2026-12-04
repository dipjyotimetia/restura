/**
 * `swagger-parser` references the Node `Buffer` global while dereferencing
 * `$ref`s. The renderer has no native Buffer, so the npm `buffer` polyfill
 * is aliased into place by `vite.config.mts`. We attach it to `globalThis`
 * here — dynamically — so the polyfill chunk never lands in the main bundle
 * for users who don't import OpenAPI specs (~12 KB saved).
 *
 * Shared by the OpenAPI importer and the contract spec loader: both must load
 * the polyfill before the parser or a fresh browser session fails.
 */
export async function ensureBufferPolyfill(): Promise<void> {
  if (typeof globalThis !== 'undefined' && 'Buffer' in globalThis) return;
  const mod = (await import('buffer')) as { Buffer: unknown };
  (globalThis as unknown as { Buffer: unknown }).Buffer = mod.Buffer;
}

/** Polyfill `Buffer`, then lazily import `@apidevtools/swagger-parser`. */
export async function loadSwaggerParser() {
  await ensureBufferPolyfill();
  const { default: SwaggerParser } = await import('@apidevtools/swagger-parser');
  return SwaggerParser;
}
