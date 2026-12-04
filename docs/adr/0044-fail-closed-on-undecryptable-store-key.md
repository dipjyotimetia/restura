# ADR 0044: Fail Closed When a Sealed Store Key Cannot Be Decrypted

**Status:** Accepted, 2026-12-03. Refines the key policy in `electron/main/security/encrypted-key.ts`.

## Context

Each electron-store (credentials, secret handles, vault, external profiles) is encrypted with a random key kept in a key file in userData, sealed by the OS keychain (`safeStorage`). Two failure modes were handled differently:

- Sealed key, keychain unavailable: fail closed (throw, store unopened, key file untouched).
- Sealed key, keychain available, `decryptStringAsync` rejects: generate a **new** key, overwrite the key file, and let the resilient store back up the now-unreadable data and reset.

A rejected decrypt is often transient (locked keyring, a Linux secret service that has not finished starting, a DBus hiccup). Overwriting the key file turned a recoverable condition into permanent loss of every stored secret. If writing the new key then failed, the unsaved key was returned and used anyway, so data written in that session was undecryptable after the next launch.

## Decision

- A decrypt failure of a sealed key **fails closed**, like the keychain-unavailable case: derivation throws, the key file is never rewritten, the store stays unopened for the session, and the status reason is `decrypt-failed` ("could not be unlocked"). Keychain-unavailable-but-sealed reports the same reason (previously the misleading `no-keyring`).
- A newly generated key that cannot be persisted now throws instead of being returned.
- The renderer treats any rejection of `store:get/has/set` as `StorageKeyUnavailableError`. `store:has` and `store:get` rethrow when the store cannot be opened instead of answering `false` / `undefined`.
- The banner's Re-check button runs `keychain.rotate`, which re-derives the keys that failed closed (no restart needed once the keychain is unlocked) and shows the outcome.

## Consequences

- If the keychain was genuinely reset (key permanently lost), the store no longer self-heals: the user sees the banner and must remove the key file and store file by hand (or reinstall) to start fresh. We accept that: silent loss of secrets is worse than an explicit, recoverable block.
- Plaintext-fallback keys and the corrupt-store backup path in `resilient-store.ts` are unchanged.
