/**
 * The per-message assertion script (#936) as it rides in the Socket.IO / Kafka /
 * MQTT `x-restura-*` extension entries: `{ enabled, script }`, field-picked on
 * export and shape-checked on import (a malformed value is dropped).
 */

export interface MessageAssertionPreset {
  enabled: boolean;
  script: string;
}

export function messageAssertionToOC(
  value: MessageAssertionPreset | undefined
): MessageAssertionPreset | undefined {
  return value ? { enabled: value.enabled, script: value.script } : undefined;
}

export function messageAssertionFromOC(value: unknown): MessageAssertionPreset | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { enabled, script } = value as { enabled?: unknown; script?: unknown };
  return typeof enabled === 'boolean' && typeof script === 'string'
    ? { enabled, script }
    : undefined;
}
