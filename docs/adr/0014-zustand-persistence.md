# ADR 0014: Zustand Persistence Strategy

**Status:** Accepted, 2026-03-18

## Context

All global state (request tabs, collections, environments, history, settings, workflows, Kafka/MQTT connections, AI) lives in Zustand stores. That state must persist across reloads on web and across launches on desktop, and on desktop it must be encrypted at rest. A single persistence story is needed so stores don't each reinvent storage, and so corrupt/old persisted data can't crash the app. This decision sits alongside [ADR 0002](./0002-multi-tab-store.md) (which defined the tab model) and [ADR 0004](./0004-security-hardening.md) (which defined the encryption key provider).

## Decision

Use Zustand's `persist` middleware for every global store, with a platform-selected storage adapter and validation on rehydrate (opt-in per store; see the 2026-12-08 amendment):

- **Web** — `src/lib/shared/dexie-storage.ts` (IndexedDB via Dexie).
- **Desktop** — `src/lib/shared/secure-storage.ts` (encrypted electron-store over IPC; the key is wrapped by Electron `safeStorage` → OS keychain, per [ADR 0004](./0004-security-hardening.md)).
- Stores that opt in validate persisted blobs against the schemas in `src/lib/shared/store-validators.ts` (or a descriptor `schema`), so malformed or outdated state is set aside rather than silently corrupting the store.

The legacy `localStorage` adapter has been **removed**; new persistence must not go through `window.localStorage`. Secrets within state follow the `SecretRef` handle pattern ([ADR 0007](./0007-secret-ref-pattern.md)) so plaintext never lands in either store.

## Consequences

**Positive**

- One persistence pattern across every store and both platforms; adapters are the only platform-specific piece.
- Schema validation on rehydrate turns "corrupt persisted state" from a crash into a recoverable reset.
- Desktop data is encrypted at rest without each store knowing about keys.

**Negative**

- Two storage backends to test (Dexie vs electron-store), including migration/rehydration edge cases.
- Each store that opts into validation needs a maintained schema, which is extra surface to keep in step with the store shape; stores without one trust their rows.

## Amendment (2026-12-04): desktop storage, migrations and backups

- **Desktop persisted stores use Dexie too.** The renderer's IndexedDB holds every persisted store on desktop as well; rows are AES-GCM encrypted under a key held by Electron `safeStorage` (`keyProvider.ts`). `secure-storage.ts` / encrypted electron-store holds only the sensitive-key vault (tokens, passwords, key passphrases).
- **`createPersistedStore` is the one way to wire `persist`.** Version-keyed `steps`, an optional Zod `schema` and quarantine come from `src/lib/shared/persistence/createPersistedStore.ts`. The `hand-wired persist storage` ratchet in `scripts/architecture.config.mts` caps the stores that still hand-write it (collections, history, settings, requestTabs, environments, aiLab); it may only go down.
- **Backups (Settings → Data) are format v2.** `{ format: 'restura-backup', version: 2, createdAt, appVersion, stores, manifest }`, where `manifest[store]` holds a SHA-256, item count and persisted version recomputed on import. An optional passphrase wraps the whole file (`restura-backup-encrypted`, PBKDF2-SHA256 at 600,000 or more iterations, AES-256-GCM). Import verifies and previews (items, persisted vs current version, whether a migration will run) before anything is written; a wrong passphrase or a tampered or truncated file writes nothing. v1 plaintext backups still import, unverified. The secret vault is never exported.

## Amendment (2026-12-08): validation is opt-in; cross-tab sync; pre-hydration writes

- **Schema validation is per store, not universal.** `createPersistedStore` accepts an optional Zod `schema`; `sidebarTree` declares one. Validation happens where a store wires it: collections, environments, settings, requestTabs, console, workflows, aiChat, aiLab, evalRuns and arenaRuns check records with `store-validators.ts` (the AI Lab stores via `partitionRecords`) and set rejects aside; the rest trust their rows. A schema is a gate, never a transform: the stored state is kept as-is on both the migrate and the same-version path, so unknown fields are not stripped.
- **Unreadable rows are backed up, not overwritten.** A row that fails to decrypt (`__undecryptable`) or parse (`__unparseable`) is moved to a backup key in the same table (the first keeps the plain name, later ones are timestamped) before the store resets to defaults; if the backup fails, writes to that row are blocked until reload. Rejected environments and workflows go to a side row stored in the store's own table, with the same protection as the live row (encrypted where the live row is), never to the plaintext `metadata` quarantine. Side rows (`environment-storage__invalid-<hash>`, `workflow-storage__invalid-<hash>`, `persistence/sideRows.ts`) are content-addressed so re-hydrating the same rejects writes nothing, capped at the newest 10 per store, and written directly rather than through the persist adapter, so they are never broadcast to peer tabs (peers also ignore `__invalid` names). No in-app panel lists side rows (nor `metadata` quarantine rows): both travel in every backup export, which is the recovery route, and startup diagnostics (`registerMigrationLogging`) log how many exist.
- **Rows from a newer build are read-only.** A row whose version is higher than the running build loads unchanged and is never written back, so a downgrade cannot re-label migrated data with an older version. zustand calls `migrate` for a newer row too and re-saves the result, so every store's `migrate` must check first: `createPersistedStore` does it, and each hand-wired store (collections, history, settings, requestTabs, environments, aiLab) calls `holdNewerRow` / `guardNewerRows` (`persistence/newerVersionGuard.ts`), which latches the row's writes off for the session.
- **Writes made before hydration are dropped when a row exists.** A persist snapshot taken before the row's hydration read resolved was built on defaults; writing it would replace the stored row. It is written only when there was no row. Custom merges that keep a pre-hydration change persist it with the store's next write. The adapter's `getItem` is the hydration read; any other reader uses `readPersistedItem`, which does not gate writes. The gate is captured when the snapshot is issued, so a debounced wrapper (`debouncedStorage`) checks the snapshot it received, not the time it flushes.
- **Cross-tab sync.** After a write the adapter broadcasts on `restura-dexie-sync`. A factory store opted in with `syncPersistedStoreAcrossTabs(useStore)` rehydrates on a peer write; writes issued during that rehydrate (its echo) are not re-broadcast. Last writer wins: a local write issued before the peer write (still queued or encrypting), or before the rehydrate read settled, is dropped rather than landing over the peer's row, and the rehydrate replaces memory with the peer's row, so that edit is lost. It is not re-persisted: after the merge, memory holds the peer's state, so re-writing it could not recover the edit. Any other store marks the row stale, stops writing it and asks for a reload. `removeItem` follows the same freeze, stale and broadcast rules as `setItem`.

## Amendment (2026-12-10): every store on the factory; upgrade fixtures

- **The six hand-wired stores use `createPersistedStore`.** collections, history, settings, requestTabs, environments and aiLab now declare their upgrades as version-keyed `steps` (exported as `<store>MigrationSteps`), so one migration no longer handles every old version in a single function. Steps must be total: they repair or pass a record through and never throw, so a bad record never quarantines a whole store (rejects are still set aside by `merge`). A bump that only rewrites the row to scrub it is a `passthroughStep`. The `hand-wired persist storage` ratchet is at 0, and the factory's own newer-row check replaces the stores' `holdNewerRow` calls.
- **Descriptors can take a `merge`.** It runs after the schema gate on every hydration (including same-version rows) and gets `undefined` for a missing or rejected row, so per-hydration repairs (collection secret scrub, environment side rows, request-tab repair, AI Lab record recovery) stay where they were. `wrapStorage` keeps request tabs debounced, and the factory's wrapper forwards the Dexie adapter's hooks, so `readPersistedItem` still reads without side effects.
- **Upgrade fixtures.** `src/lib/shared/persistence/__tests__/__fixtures__/store-upgrades/<table>/v<N>.json` holds a row as each released version of those six stores wrote it; `storeUpgrades.test.ts` hydrates every fixture through the real persist pipeline and checks that it lands on the current version without quarantine, keeps the user's data and is stable on a second hydration. Bumping a store's version fails that test until a fixture for the version it leaves behind is added.

## Amendment (2026-12-25): one row per history entry

- **History entries have rows of their own.** The history used to be one row, so every send serialised, encrypted and wrote all of it (over 100 MB with 1,300 entries of 60 KB). An adapter created with `entryList` (`persistence/entryRows.ts`; only `history` uses it) keeps the state without the list in the store's row, plus `rows`, the ids of the entry rows in order (`history-storage#<uuid>`, encrypted like the store's row). A write stores the entries it has not stored before and deletes the ones that left the list, compared by reference, so entries must be replaced and never edited in place.
- **The list never points at a missing row.** The store's row changes in the same IndexedDB transaction as the last new entry rows. When the store's row on disk is not the one this tab last read or wrote (data cleared, backup restored, another tab), all entries are written again. Rows no list mentions (left by a crash or a full disk) are deleted by the next write before it adds new ones, except while a store row that could not be read is set aside. An entry keeps its row id when a failed write is tried again. One unreadable entry is set aside alone and the rest of the history loads; if it cannot be set aside, the read fails and nothing is written over it.
- **Persisted version 6.** The state's shape is unchanged; the bump keeps an older build from reading the short row as an empty history and saving that (it shows no history and writes nothing). The first launch splits the old row in the background. Backups hold the entry rows like any other row, and backups made before still import.

## Amendment (2026-12-25): saved data that is lost, unreadable or cannot be written

- **Never empty without a word.** Chromium deletes an IndexedDB it finds damaged and opens an empty one, and a database that does not open hydrated every store with defaults. `persistence/savedDataCheck.ts` compares what the stores loaded with what desktop main remembers (`electron/main/storage/saved-data-guard.ts`) and `SavedDataNotice` tells the user. Damaged files move to `saved-data-damaged-<date>` in the profile, never deleted except by Clear all data. A loss stays on record in `saved-data-copies/state.json` and is announced at every start until the user restores the copy or continues without it; a failed restore changes nothing and brings the notice back. A database without such a record (made by an older build) is taken to have held data.
- **A copy per start.** Before the first window opens, main copies the profile's `IndexedDB` folder. It becomes the good copy once the renderer has read its data, and is what the notice offers to restore. Above 100 MB, or when it would leave less than 200 MB free, files that LevelDB never rewrites are hard-linked instead. Rows stay encrypted under the same key.
- **Failed writes are held.** The newest change of each row that could not be written stays in `persistence/failedWrites.ts`. It says so once, reopens the database, and writes again every 5 to 30 seconds until everything is saved. The quit handshake reports what is still held as unsaved.
- **Web and self-host** get the same notices for a database that cannot be read or written. They have no copy to restore: a page cannot reach the browser's database files.
- **Encrypted store files** that `createResilientStore` had to reset are named to the user, with the kept `.corrupt-<date>` file.

## References

- Code: `src/lib/shared/dexie-storage.ts`, `src/lib/shared/persistence/`, `src/lib/shared/store-validators.ts`
- Related: [ADR 0002 (multi-tab store)](./0002-multi-tab-store.md), [ADR 0004 (security hardening)](./0004-security-hardening.md), [ADR 0007 (SecretRef)](./0007-secret-ref-pattern.md)
