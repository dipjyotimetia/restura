import { redactCollectionSecrets } from '@shared/secrets/collection-redaction';
import type { Collection } from '@/types';

/**
 * Folder sync (ADR 0047): main merges external changes from redacted content,
 * so any secret value that exists only in this renderer (an unsaved bearer
 * token, a secret variable, a client secret) would come back blank. There is no
 * safe way to put it back: a remote change to a token URL, a `{{baseUrl}}`
 * variable, inherited auth, a script or a header can redirect where it is sent.
 * So while such a value exists the merge is never adopted automatically; the
 * user chooses keep local / load external instead (fail closed).
 *
 * True when redaction would change anything outside the `_oc` provenance bag
 * (which mirrors disk and is redacted on every save anyway).
 */
export function hasLocalOnlySecrets(local: Collection): boolean {
  return stableJson(local) !== stableJson(redactCollectionSecrets(local));
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, (key, inner) => (key === '_oc' ? undefined : inner));
}
