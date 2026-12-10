import { redactCollectionSecrets } from '@shared/secrets/collection-redaction';
import type { Collection } from '@/types';

/**
 * File collections (ADR 0047 / ADR-0007): disk and main only ever see redacted
 * content, so an in-place reload or a folder-sync merge rebuilt from disk would
 * blank any secret value that exists only in this renderer. Main merges from
 * redacted content,
 * so any secret value that exists only in this renderer (an unsaved bearer
 * token, a secret variable, a client secret) would come back blank. There is no
 * safe way to put it back: a remote change to a token URL, a `{{baseUrl}}`
 * variable, inherited auth, a script or a header can redirect where it is sent.
 * So while such a value exists the merge is never adopted automatically; the
 * user chooses keep local / load external instead (fail closed).
 *
 * True when redaction would change anything, `_oc` provenance bags included:
 * after an import and a save the bag still holds plaintext in memory (WebSocket
 * or opaque auth, nested OAuth2 credentials, passphrases, proxy passwords) that
 * disk no longer has. A plaintext value that is also on disk counts too (fail
 * closed). Saving does not clear the condition: a save writes the value
 * redacted but the renderer keeps it in memory. Only moving it into the vault
 * (a SecretRef handle) or reloading from disk (losing it) does.
 */
export function hasLocalOnlySecrets(local: Collection): boolean {
  return JSON.stringify(local) !== JSON.stringify(redactCollectionSecrets(local));
}
