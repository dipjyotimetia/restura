// Capability rows: Collections, workflows and browser capture.
// Order is significant: it is the row order of docs/CAPABILITY_MATRIX.md.
import type { CapabilityRow } from './types';

export const WORKSPACE_CAPABILITIES = {
  'collections.file': {
    label: 'Filesystem-backed collections',
    web: false,
    desktop: true,
    notes:
      'A folder opens without the request files and folder settings that cannot be read (conflict markers, invalid YAML, a missing field, no permission): the sidebar lists each with its line and reason until it is fixed, and no save, commit or sync writes, deletes or commits it. Only the root document must be readable. Web and self-host have no filesystem. Deliberate difference: the CLI fails and names every such file, because skipping a request could let a CI run pass without it',
  },
  'collections.git': {
    label: 'Git operations on collections',
    web: false,
    desktop: true,
    notes:
      'System-Git status, diff, staging, commits, branches, fetch/pull/push, and explicit resumable merges for registered OpenCollection directories; structured YAML conflict resolution validates before staging. Repo hooks and diff.external never run (core.hooksPath set to the null device, safe.bareRepository=explicit), and renderer file reads/writes refuse paths inside .git/',
  },
  'collections.folderSync': {
    label: 'Collection sync through a synced folder (iCloud / Dropbox / OneDrive)',
    web: false,
    desktop: true,
    notes:
      'Shipped (ADR 0047 phase 1): opt-in, off by default (Settings > General > Collection sync and sharing; kill switch collections.sync). Electron main enforces both too: the renderer pushes { optIn, flag } over collection-sync:set-gate (closed until the first push) and main refuses enable and merge-external while it is closed, turning folder sync off everywhere when it closes at runtime. A filesystem-backed collection in a folder synced by iCloud Drive, Dropbox, OneDrive, Syncthing or Nextcloud: conflict copies are detected (shared/sync/conflict-copies.ts), merged against the per-file base the renderer last loaded (kept in userData, never advanced by a save) with the structured 3-way merge. Only Dropbox/Nextcloud/Syncthing copies with a trusted base auto-apply, when one-sided or cleanly combined; iCloud/OneDrive look-alikes, copies found at enable and overlaps go to the resolver. The overwritten original and the copy are archived in userData. Unsaved edits plus an external change merge in memory and stay unsaved, except while the window holds secret values that exist only in memory (an inline token, a secret-like header, param or variable, or a plaintext value in an imported provenance bag): then the user chooses keep local or load external. Merges are serialised per collection and acknowledged, so one adopted merge is not repeated. For every file collection (folder sync on or off), a clean in-place reload that would drop such in-memory secrets asks instead, including reloads after an in-app git checkout, pull, merge, discard or Sync that changed the files in the folder (a content hash before and after; commit-only steps ask nothing). Unsaved edits are never reloaded over after git, and watcher events during a git write (plus a 1.5 s grace) count as git changes: the dialog is worded for git and Keep local keeps the version unsaved instead of re-saving over what git brought in. In-memory secrets do not survive a restart: on open, disk is authoritative. Placeholders and partial downloads are ignored. Self-host and web have no filesystem; the CLI reads the folder as a normal OpenCollection directory and skips sync artefacts in OWS workflow folders. Deliberate difference: the CLI reads a synced folder as it is, so a high-confidence conflict copy (e.g. "ping (conflicted copy).yaml") that desktop would merge loads as an extra request; skipping it silently could hide requests, so resolve conflicts on desktop before a CLI run',
  },
  'collections.gitSync': {
    label: 'One-click git Sync (commit, fetch, merge, push)',
    web: false,
    desktop: true,
    notes:
      "Desktop Git dialog Sync button (ADR 0047): commits only OpenCollection-managed files (other changed paths are refused and listed) after an inline-secret scan, fetches, fast-forwards or merges through the structured conflict resolver, re-scans every outgoing commit for inline secrets, then pushes (publishing the branch on first push). Uses the same hook-free system Git (ADR 0043) and the user's credential manager or SSH agent; Restura stores no Git credentials. Gated by the collections.sync kill switch only, not the cloud-sync opt-in; Electron main refuses Sync and set-remote while the pushed kill switch is off (code sync-disabled). No git on web or self-host. CLI parity: none needed, the CLI reads a checked-out repository and users sync it with their own git. A git-backed collection cannot also bind another sync channel",
  },
  'collections.shareLink': {
    label: 'End-to-end-encrypted collection share links',
    web: true,
    desktop: true,
    notes:
      'Opt-in (ADR 0047; Settings > General > Collection sync and sharing + kill switch collections.sync; the Worker and self-host share routes return 501 while the flag is off). The collection is always redacted through prepareCollectionForSync (auth fields and secret variables blanked; custom headers, bodies and scripts travel as-is; environments excluded), gzip-compressed and encrypted client-side with AES-256-GCM; the key is only in the link (https://<app>/#/s/<id>?[a=<api>&]k=<key>, all after #, never sent; a= only for split app/API deploys). Ciphertext goes to /api/share: Worker + R2 when the SHARE_BUCKET binding is configured, a filesystem store on self-host with SHARE_ENABLED=true, or 501 when neither; or to an encrypted share file (works with no server). Desktop has no share server of its own (creates links only when VITE_WORKER_URL points at one; share files always) and opens restura://share links through the import review. The CLI imports (restura import, restura run <share-url>). Where a link on another server can be opened from: a hosted or self-host web instance downloads through /api/import/fetch, so only from public HTTPS origins or from itself (its own /api/share); the CLI (--allow-localhost / --allow-private-ips) and desktop (Settings > Security: Allow localhost / Allow private network addresses, through the DNS-pinned guard, /api/share/<id> only, no redirects) can opt into localhost and private networks. Pasted links accept any https origin and http only on loopback; restura://share deep links stay public-HTTPS-only (the parser runs in main, which cannot read the Security settings), so paste a LAN or localhost link instead',
  },
  'collections.s3Sync': {
    label: 'Bring-your-own S3-compatible bucket sync',
    web: true,
    desktop: true,
    notes:
      'Opt-in (ADR 0047, Settings > General > Collection sync and sharing, kill switch collections.sync, enforced by the renderer service and by the /api/sync/s3 route, which returns 501 when off; and by Electron main, which refuses bind, sync and commit while the pushed gate is closed and cancels running syncs when it closes; list, cancel and unbind stay allowed): sync an app-stored collection to a bucket the user owns, or pull one into an empty local collection. SigV4 via shared/sync/s3, a compare-and-swap manifest (If-Match / If-None-Match; conditional-write support is verified by a probe at bind time and the provider is refused if it fails, so B2/Wasabi work only if the probe passes), immutable content-addressed blobs, per-file structured 3-way merge, rollback guard; client-side encryption on by default (PBKDF2 + AES-256-GCM, keyed blob names, encrypted file list). Desktop signs in main with the key as a keychain handle; web and self-host keep the key in memory for the session and sign through the narrow /api/sync/s3 Worker route (no bucket CORS; hosted refuses private endpoints, self-host honours ALLOW_PRIVATE_IPS). The merge base commits only after the pulled collection is applied; a pull never grafts a local secret onto a remotely changed, renamed, moved or removed item (untouched items stay local verbatim; a changed or vanished secret-bearing item asks keep local / take remote per item, and taken items are listed for re-entering their secrets). Hand-edited resolutions are redacted before upload. Throttling (429 / 503 SlowDown) backs off with jitter for idempotent requests in every backend. /api/sync/s3 has its own rate-limit bucket of 600 requests a minute per client (per isolate on Workers, also with the RATE_LIMITER binding; per process on self-host), separate from the 100/min proxy budget, and the web client waits out the full Retry-After (capped at 60 s). Desktop honours the Security settings for localhost and private IPs. The CLI pulls read-only (restura run s3://bucket/prefix/<id>), refuses a plaintext manifest when a passphrase or --s3-require-encryption is given, and keeps no rollback state between runs. No blob garbage collection. Folder/git-backed collections refuse a second channel',
  },
  'collections.brokerPresets': {
    label: 'Kafka / MQTT connection presets in collections',
    web: false,
    desktop: true,
    notes:
      'Save a Kafka or MQTT tab to a collection and reopen it prefilled; {{var}} resolved at send time. Presets round-trip through OpenCollection (x-restura-kafka / x-restura-mqtt) and git-native collections; credentials stay in the desktop secure store and are never exported. Web lists imported presets but opens the desktop-only panel; the CLI skips them. Postman v3 imports and exports carry Kafka / MQTT items (broker-only options such as SASL, TLS paths and schema registry are reported as not exported); the CLI still skips them without counting it as import loss',
  },
  'collections.streamPresets': {
    label: 'WebSocket / Socket.IO connections in collections',
    web: true,
    desktop: true,
    notes:
      'Save a WebSocket or Socket.IO tab to a collection and reopen it prefilled (URL, subprotocols / namespace / path, handshake headers, query and auth rows, reconnect options, subscribed events, composer draft and saved messages); {{var}} resolved at send time. OpenCollection: WebSocket is a native websocket item (Restura-only fields in x-restura-websocket), Socket.IO rides in x-restura-socketio; git-native collections round-trip. Postman v3 websocket-request / socket.io-request import as these items (older placeholder folders are upgraded) and export back. The in-app collection runner skips both with a notice. The CLI runs saved WebSocket items and reports Socket.IO as skipped. Postman v2.1 drops both (reported); Insomnia and Bruno get named stubs. Export redaction blanks credential-named header / query rows, every literal Socket.IO handshake auth value and URL userinfo; these rows are stored as typed (not keychain handles), like the live connection',
  },
  'collections.httpFileImport': {
    label: 'Import .http / .rest files',
    web: true,
    desktop: true,
    notes:
      'REST Client, JetBrains and Visual Studio files go through one shared parser (shared/collections/http-file). The app imports a copy: @variables become an environment, and a file that a body names is reported, not read. restura run api.http and the VS Code extension run the file as it is, with body files, http-client.env.json environments, values from earlier responses and, only when allowed by name, the machine environment',
  },
  'collections.postmanImport': {
    label: 'Postman v2.x / v3 import',
    web: true,
    desktop: true,
    notes:
      'Postman v2.0 / v2.1 JSON and v3 (a folder, a .zip, or a single JSON/YAML file) are auto-detected and parsed by one shared importer. Every dropped or approximated construct appears in an import report, and unmodelled data is kept in a store-scoped _postman sidecar (file-backed collections on disk keep only No Auth and the name of an unsupported auth type; ADR 0034). Unsupported auth (hawk, jwt, edgegrid, asap, azure, sasl, akamai) imports as none with a warning (the raw auth is kept in the sidecar); WebSocket / Socket.IO items import as native collection items (collections.streamPresets); LLM / data items become placeholder folders; vault secret variables and v2.1 type: "secret" variables import value-less with a warning; archives are capped at 50 MB and path traversal is refused. An explicit Postman noauth imports as No Auth and is sent with no credential, whatever is above it. Requests with, or below a folder or collection with, an unsupported auth (hawk / jwt / …) are refused at send instead of using an ancestor credential, on web, desktop and the CLI: single sends of every protocol, the collection runner (skipped), workflows and AI Lab tools. The CLI (restura run) accepts the same inputs, prints the report on stderr and in the json reporter, and --strict-import exits 2 on any report entry',
  },
  'collections.postmanV3Export': {
    label: 'Postman export (v3 default, v2.1 single file)',
    web: true,
    desktop: true,
    notes:
      'Collection menu > Export: Postman v3 (folder or zip) is the default and listed first; Postman v2.1 (single file, for Newman) is the Newman-compatible single-file option. v3: web and self-host download <name>.postman-v3.zip; desktop writes <picked>/<name>/, asks before replacing a non-empty folder and removes only Postman layout files. v2.1: one <name>.postman_collection.json download on every platform, valid against the v2.1.0 schema; all v2.1 auth types round-trip (basic, bearer, API key, digest, OAuth 1.0, OAuth 2.0, AWS SigV4, NTLM, no auth, inherit), and data kept from a v2.1 import (saved responses, protocolProfileBehavior, extra events, hawk / edgegrid auth, item and path variables, file paths) is restored. Both formats show an export report of what they cannot hold (v2.1: gRPC, SSE, MCP, WebSocket, Socket.IO, Kafka and MQTT items, WSSE and jwt / asap auth; both: secret variable values, keychain-stored secrets, Restura-only settings, and more). An explicit Postman noauth (kept from import) is exported as an explicit noauth block, never as inherit. Auth secrets follow the existing include-secrets prompt; with secrets excluded, credential-named form-body rows (urlencoded / form-data) and nested OAuth2 parameter rows are blanked too, in every exporter (Postman, Insomnia, OpenCollection, Bruno); keychain handles and secret variables are always exported empty. The CLI has no export command (#1204)',
  },
  'workflows.ows': {
    label: 'Workflows',
    web: true,
    desktop: true,
    notes:
      'Safe sequential, guarded, loop, and recovery controls execute with typed data/output, timeout/cancellation, and binding-only HTTP or GraphQL saved-request calls. GraphQL mutations require explicit approval. Other controls, event/process tasks, inline transport configuration, and unsupported transports are rejected before persistence or execution.',
  },
  'workflows.arazzo': {
    label: 'Arazzo workflows (import, validate, export, run HTTP steps)',
    web: true,
    desktop: true,
    notes:
      'Arazzo 1.0 / 1.1 descriptions import with the OpenAPI 3.x / AsyncAPI 3.x files they name (matched by file name; nothing is fetched), are validated against the shared profile (shared/arazzo/, ADR 0048) and export to YAML or JSON unchanged. Unsupported constructs (XPath, querystring parameters, multipart bodies, JSONPath function extensions, cross-document workflows, goto a workflow) are listed as issues, never dropped. HTTP steps run through the same HTTP adapter as a Send, so the Worker / Electron SSRF guard and header policy apply. The CLI runs the same files with restura workflow run <file> [workflow-id]',
  },
  'workflows.arazzoMessageSteps': {
    label: 'Arazzo Kafka / MQTT / SSE message steps',
    web: false,
    desktop: true,
    notes:
      'Desktop and CLI. Desktop runs send / receive steps over the existing Electron Kafka, MQTT and SSE clients (short-lived per-run connections, Kafka receives in browse mode so no consumer group moves, main-side broker and SSRF guards apply); Broker logins (Kafka SASL PLAIN / SCRAM, OAUTHBEARER with a static token, AWS MSK IAM with a named AWS profile read in main, or a client certificate only; MQTT user name and password; CA, client certificate and key files for kafka-secure / mqtts servers) keep the password, token and key passphrase in the main-process secret store and send only handles bound to the run connection. The CLI (restura workflow run) does the same with its own clients behind the broker guard (--allow-localhost / --allow-private-ips): --broker-auth reads passwords and tokens from environment variables, aws-msk-iam signs with the AWS default credential chain, --broker-tls names CA / certificate / key files read at dial time. On both, every Kafka broker connection, advertised brokers included, is checked at dial time. Web and self-host have no broker transport and fail these steps with an explicit error',
  },
  'capture.desktopBridge': {
    label: 'Browser capture desktop bridge',
    web: false,
    desktop: true,
    notes: 'Loopback receiver for the Restura capture extension; no browser TCP listener',
  },
  'collections.sampleOnFirstVisit': {
    label: 'Sample collection loaded on the first visit',
    web: true,
    desktop: false,
    notes: 'The desktop app offers it on the welcome screen and in the empty sidebar',
  },
} as const satisfies Record<string, CapabilityRow>;
