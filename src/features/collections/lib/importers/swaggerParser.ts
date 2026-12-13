import type { OpenAPI } from 'openapi-types';
import type { OpenAPIDocument } from '@/types';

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

function isOpenAPIDocument(value: object): value is OpenAPIDocument {
  return (
    'info' in value &&
    value.info !== null &&
    typeof value.info === 'object' &&
    'paths' in value &&
    value.paths !== null &&
    typeof value.paths === 'object'
  );
}

/**
 * Dereference `$ref`s against the parser's document type, then narrow to the
 * importer's `OpenAPIDocument`. External refs stay unresolved.
 */
export async function dereferenceOpenAPI(
  document: Record<string, unknown>
): Promise<OpenAPIDocument> {
  const parser = await loadSwaggerParser();
  const dereferenced = await parser.dereference(document as OpenAPI.Document, {
    resolve: { external: false },
  });
  if (!isOpenAPIDocument(dereferenced)) {
    throw new Error('Invalid OpenAPI document: missing info or paths after dereference');
  }
  return dereferenced;
}
