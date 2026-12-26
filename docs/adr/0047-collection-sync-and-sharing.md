# ADR 0047: Opt-in Collection Sync and Sharing Through Storage the User Owns

**Status:** Accepted, 2026-12-09. Implemented 2026-12-10: phases 0-4 (shared foundation, folder sync, git Sync, share links, S3 bucket sync), the **Settings → General → Collection sync and sharing** toggle and the Electron main-side gate (invariant 6). Everything stays opt-in and off by default. Builds on [ADR 0007](./0007-secret-ref-pattern.md) (SecretRef handles), [ADR 0043](./0043-electron-git-runtime-hardening.md) (hook-free system Git) and the structured merge used by the desktop Git dialog. Revises the "Cloud sync and shared workspaces" non-goal in `docs/ROADMAP.md`.

## Context

_This section records the situation before the decision; it is kept as written. Everything described in **Decision** has since shipped._

Teams that use Restura share collections today by committing an OpenCollection directory to Git, or by exporting a file and sending it. Both work, but:

- non-Git users (QA, support, product) have no way to keep a shared collection current;
- a synced folder (iCloud Drive, Dropbox, OneDrive) holding a filesystem-backed collection silently produces provider "conflict copies" when two people edit at once;
- sharing one collection with one person means an export file in chat, with no protection if it leaks;
- the desktop Git dialog has every step (status, commit, fetch, merge, push) but no single "Sync" action.

`docs/ROADMAP.md` listed "Cloud sync and shared workspaces" as a non-goal because "your data stays on your machine". The product-tree entry `team-sync` was then `exploring` an "encrypted relay you host, no cloud account" (it now describes the four shipped channels). The constraint is the point of the product: no Restura account, no Restura-held plaintext.

## Decision

Collection sync and sharing is **opt-in (off by default), bring-your-own-storage, client-side encrypted, and account-free**. Restura never stores a collection it can read.

Four channels, delivered as phases on top of a shared Phase 0:

| Phase | Channel | What it is |
|---|---|---|
| P0 | Foundation | `shared/sync/`: types, crypto, always-redact preparation, keyed-array structured merge; capability rows, opt-in setting, kill switch. |
| P1 | Folder sync | Harden filesystem-backed collections in an OS-synced folder: detect provider conflict copies, keep a base snapshot, resolve with the structured 3-way merge UI. Change detection is by content hash against the last loaded/saved snapshot, so an ABA edit (changed elsewhere and changed back to identical bytes) counts as no change; the per-renderer snapshot is in memory, so after a restart a dirty renderer merges against the last-loaded sync base. Only Dropbox/Nextcloud/Syncthing copies auto-apply; iCloud/OneDrive look-alikes go to the resolver, which also offers a non-destructive keep-both. An in-memory merge into unsaved edits is adopted only when the renderer holds no local-only secret values; otherwise the user picks keep local or load external (no re-grafting of secrets into a merge). Any value redaction would blank counts: auth secrets, a secret-like header, param or variable, including a `{{token}}` reference in an auth field, an `Authorization` header or a `token` param, or plaintext in an `_oc` provenance bag. A clean in-place reload that would drop such a value asks the same question, for every file collection whether folder sync is on or not, including the reload after an in-app git checkout, pull, merge (any outcome), discard or Sync that changed the worktree. "Changed" is a hash of the collection folder's files (path and content, `git:worktree:fingerprint`: streamed, symlinks and special files never followed or opened, files over 16 MiB by size and mtime, more than 20,000 files counts as changed) before and after, so a commit-only step (completing a merge, Sync continuing a ready-to-commit merge) asks nothing; for a successful Sync the result must also report a pull or conflicts; an unknown fingerprint counts as changed. A git operation that changed nothing reloads nothing and asks nothing. Unsaved edits are never reloaded over after git: with folder sync they merge in memory, otherwise the git dialog is raised. After git the dialog says git already changed the disk, and Keep local never re-saves: it keeps the version in the app as unsaved, because re-saving would overwrite what git brought in and the next Sync would push that as a revert. While an operation that can rewrite files runs (checkout, pull, merge steps, discard, Sync), and for 1.5 s after it (longer than the watcher's write-finish wait plus debounce), the renderer marks the folder as changed by git, so a watcher event that beats the reload (a Sync still pushing, a merge left for the user) gets the git dialog too, and an open external dialog is re-worded for git when the reload runs. Known limits: the marker is per renderer window, so a git command run outside Restura (a terminal) is an external change; and an event later than the grace period from a slow disk is treated as external, where Keep local saves (and folder sync archives the overwritten version). A failed folder-sync enable shows an error state and one toast, keeps unsaved edits marked, and stays visible across saves until an enable succeeds. Only first open, watcher restore and the dialog's Load external load raw: in-memory secrets do not survive a restart, so after one, disk is authoritative. Without folder sync, Keep local simply overwrites the external change; only folder sync archives it. Turning folder sync off forgets the base and the renderer's snapshots, so a later enable never merges against a stale base. |
| P2 | Git Sync | One desktop button over the existing Git integration: commit all, fetch, merge (structured), push. |
| P3 | Share links | AES-256-GCM envelope; the key lives only in the URL `#fragment`. Ciphertext goes to an opt-in share store behind a `ShareStore` port (Worker + R2 on web, filesystem on self-host) or to a file. Import on web, desktop and CLI. |
| P4 | S3 bucket sync | Sync to an S3-compatible bucket the user owns. SigV4 via `signSigV4` (`shared/protocol/auth-signer.ts`), a manifest updated by compare-and-swap (`If-Match`), content-addressed objects, optional client-side encryption. |

### Per-platform matrix

| Channel | Web | Self-host | Desktop | CLI |
|---|---|---|---|---|
| Folder sync (`collections.folderSync`) | no (no filesystem) | no | yes | reads the folder as an OpenCollection directory |
| Git Sync (`collections.gitSync`) | no (no git on web) | no | yes | reads a checked-out repository |
| Share links (`collections.shareLink`) | create + import; hosted store via Worker + R2 | create + import; filesystem store | share files always; links only when built with `VITE_WORKER_URL`; import | import |
| S3 sync (`collections.s3Sync`) | yes; credential session-only | as web | yes; credential as keychain handle | read-only pull |

The capability rows are declared in `src/lib/shared/capabilities/workspace.ts`.

### Phase 0 contracts (`shared/sync/`)

- `structured-merge.ts`: the 3-way merge formerly in `shared/git-merge.ts` (which now re-exports it). Arrays whose elements are all plain objects with a unique `id` (or else `name`) merge per element: order follows local, incoming additions append, a one-sided deletion applies when the other side did not edit the element. Local-deleted vs incoming-edited falls back to one whole-array conflict.
- `engine-merge.ts` (added 2026-12-23): sibling position (`info.seq`) is derived from array order, so it merges as an order per folder, never as file content. A position-only difference is not an edit when the other side deleted the file; both sides moving the same items differently stays a conflict.
- `engine-renames.ts` (added 2026-12-25): files carry no id, so before the per-file merge each device's renamed or moved requests and folders are found by content against the last synced version (a request: the same URL and at least half of its content; a folder: at least half of what its files hold), and base, local and remote are brought to one set of paths. Uncertain pairs, and renames that would put two files on one path, are left to the plain merge. A folder that one side deleted while the other added to it keeps its `_folder.yaml`. On apply, `engine-rename-pairs.ts` pairs renamed items the same way so ids (open tabs) survive.
- `types.ts`: `SyncManifest`, `SyncObjectMeta`, `RemoteRef`, `CollectionSyncProvider` (`putManifest` with `ifMatch` CAS, rejecting with `SyncConflictError`), `ShareTarget`, `SyncBinding` (credential is a `SecretRef` handle).
- `crypto.ts`: WebCrypto only, runtime-neutral. Random AES-256-GCM keys, PBKDF2-SHA256 (default 600,000 iterations, shared with encrypted backups), base64url, and a strictly parsed `{v:1, alg:'A256GCM', iv, ct}` envelope.
- `prepare-collection.ts`: `prepareCollectionForSync(collection)` is the **only** entry point a sync or share path may upload or encrypt. It runs `redactCollectionSecrets`, then emits the OpenCollection directory layout (`shared/opencollection/layout.ts`, the same serializer the desktop folder writer uses) and the bundled single file, plus the redaction count.

### Invariants

1. **Always redact through `prepareCollectionForSync`.** Never through the export dialog's optional "include secrets" toggle. Inline secrets are blanked (a value made only of `{{variable}}` references is not one and travels as it is); SecretRef handles travel as handles and resolve only on the machine that owns them. Redaction is slot- and name-based: auth fields, credential-named headers (`Authorization`, `Cookie`, …) and secret variables are blanked, and `_oc` / `_postman` passthrough bags are sanitised; custom headers, raw bodies, scripts and plain params are **not** scanned. `prepareCollectionForSync` also drops non-variable `config.environments` and private variables. An unencrypted bucket manifest is not authenticated; encrypted buckets authenticate every object (AES-GCM with the object key as AAD). Applying a pull never silently changes a node that holds a local secret: untouched nodes stay local verbatim, and a changed or vanished node that holds a local secret waits for a keep-local / take-remote decision (bucket sync, `shared/sync/engine-reconcile.ts`). Taking the remote puts a secret back only where nothing about it changed (amended 2026-12-25, `shared/sync/own-secrets.ts`): the same header, param or variable row by its unique name, or the same auth block as a whole, on a node whose URL host and scripts are the same; it is never sent, and every other secret stays blank and is named before the user chooses. Hand-edited conflict resolutions go back through `prepareCollectionForSync` before they are pushed. The `collections.sync` kill switch is enforced by the renderer service and the `/api/sync/s3` Worker route (501 when off); Electron main enforces the gate pushed by the renderer (invariant 6): bind, sync and commit need the opt-in and the kill switch, list, cancel and unbind stay allowed, and closing the gate cancels running syncs.
2. **Environments are excluded from v1.** Only the Collection (including collection variables, redacted) syncs.
3. **Sync credentials** are SecretRef handles on desktop (`SyncBinding.credential`) and session-only on web: never persisted to Dexie, never exported, never logged.
4. **No telemetry events** for sync or share activity: no counters, no locations, no share ids.
5. **One channel per collection.** A git-backed collection refuses a second channel (`SyncChannelInUseError`); sync channels never fight over the same files.
6. **Off by default.** `settings.collectionSync.enabled` defaults to `false`; the `collections.sync` feature flag is a kill switch that can veto it (fail-open like every flag). One toggle, **Settings → General → Collection sync and sharing**, shown on every platform while the kill switch is on, turns on share links, bucket sync and (desktop) folder sync. Electron main enforces the gate too, as defence in depth rather than a security boundary: the renderer pushes `{ optIn, flag }` over `collection-sync:set-gate` once settings have hydrated and flags have loaded (or a 3 s flag wait ran out), and on every change; main starts closed, and folder-sync startup awaits the first push. The gate is global in main: with several windows open the last push wins, which is consistent because every window reads the same settings and flags. Folder-sync enable and merge-external (and bucket sync) need opt-in and flag (`assertCollectionSyncAllowed('optIn')` in `electron/main/sync/collection-sync-gate.ts`); git Sync and set-remote need the flag only (`'flag'`). Closing the gate at runtime turns folder sync off for every collection, as turning it off does. Web and self-host have no main process; their share and bucket routes return 501 while the flag is off.
7. **Parity.** Share-link import must behave the same on web, self-host, desktop and the CLI; platform differences are declared in the capability rows, not discovered.

### Folder sync state (updated 2026-12-25)

Main keeps two snapshots per folder in userData: the version last loaded from disk, which is the base of a merge (`sync-base`), and what the app has saved since (`sync-saved`). Without the second one, a save made before a crash looked like somebody else's change at the next start, and gave conflict copies of the user's own edits. A merge also returns which file each item is in, so that the next save writes to the merged files and makes no second copy of a hand-named one.

## Non-goals

- Restura accounts, sign-in, or any identity on the server.
- Hosted team workspaces, presence, or real-time co-editing.
- Consumer-drive OAuth APIs (Google Drive, Dropbox, OneDrive APIs). Folder sync uses the OS client already on the machine.
- Git on web or self-host.
- Syncing environments or secret values (v1).

## Considered Options

- **Hosted sync service with accounts.** Rejected: contradicts the product's reason to exist, and makes Restura a custodian of user data.
- **Encrypted relay the user hosts** (the earlier `team-sync` idea). Deferred: a relay is one more service to run; an S3-compatible bucket gives the same property (storage the user controls, ciphertext only) with infrastructure teams already have.
- **Consumer-drive OAuth integrations.** Rejected: a verified OAuth app per provider, token custody, and scopes that read the user's whole drive, for a result the OS sync client already provides.
- **Whole-array conflicts** (the previous merge). Rejected for sync: two people adding different headers is the common case and must not conflict.

## Consequences

- One redaction path and one serializer for every channel: a redaction fix lands once.
- Share links and encrypted buckets are unreadable to Restura and to the storage provider; a lost key or passphrase means lost data (no recovery).
- The keyed-array merge changes what the desktop Git dialog reports: header/param/variable rows now conflict per element (`/headers/0/value`) instead of as a whole array.
- The ROADMAP non-goal is narrowed to hosted accounts and workspaces.

## References

- `shared/sync/`, `shared/opencollection/layout.ts`
- `shared/secrets/collection-redaction.ts`
- `src/lib/shared/capabilities/workspace.ts`
- `shared/feature-flags-types.ts` (`COLLECTION_SYNC_FLAG`)
- `docs-site/src/data/product-tree.ts` (`team-sync`)
