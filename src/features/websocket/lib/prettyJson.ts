import { jsonLosesPrecision } from '@shared/text/lossless-json';

/**
 * Pretty-print a JSON message for the inspector. Falls back to the raw text
 * when it is not JSON, or when re-serialising would change a value (integers
 * beyond 2^53 are rounded by `JSON.parse`), so the inspector never shows data
 * the peer did not send.
 */
export function tryPrettyJson(content: string): string {
  if (jsonLosesPrecision(content)) return content;
  try {
    return JSON.stringify(JSON.parse(content), null, 2);
  } catch {
    return content;
  }
}
