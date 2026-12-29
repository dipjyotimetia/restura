# Changelog

All notable changes to Restura will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

[GitHub Releases](https://github.com/dipjyotimetia/restura/releases) are the
canonical notes (`docs/RELEASE_NOTES_TEMPLATE.md`). The sections from 1.16.0
through 1.19.0 below are those published bodies, with the SBOM footer omitted;
1.20.0 and 1.21.0 are written up from the commits between releases.
Older tags are not copied here. `main` is past v1.21.0; changes since then are listed under Unreleased.

## [Unreleased]

### Added

- **Choose a collection's environment by name** (#1592). `restura run ./api --env-name staging`
  uses an environment saved in the collection, after the one it extends. It ranks above
  `--globals` and below `--env`. In VS Code, the picked environment now goes to **Run test**
  and the Test Explorer too, and the collection's own variables still apply.
- **Run `.http` files as they are** (ADR 0052). `restura run api.http` runs a REST Client,
  JetBrains or Visual Studio file in CI, and the VS Code extension shows **Send** and
  **Run test** above each request. Both read `http-client.env.json` environments
  (`--env-name`), bodies from files and values from earlier responses
  (`{{login.response.body.$.token}}`). What can't be followed is named with its line, and
  a request it would change is not sent. A file reads the machine's variables only for
  names you allow (`--allow-env`). New flag `--line <n>` picks a request by its line.
- **Update a collection from a newer OpenAPI spec** (ADR 0051). Importing a spec
  again offers **Update** next to **Keep both** and **Replace**. It takes what the
  spec changed and keeps your auth, scripts, tests, values and folders. The review
  names each edit that it keeps against the spec, a request whose operation is gone
  stays and is marked **Not in spec**, and the update can be undone.
- **OAuth 2.0 sign-in with an authorization code on desktop.** **Get access token**
  opens your browser and receives the redirect on this computer. Leave **Redirect
  URI** empty for a free port, or enter the `http://127.0.0.1` address you registered.
- **Socket.IO and MCP on the public echo server**: new Socket.IO and MCP tabs open
  with `https://echo.restura.dev` and `https://echo.restura.dev/mcp`, so both can be
  tried without running a server. The docs have a sample for each. Self-hosted builds
  can change the addresses with `VITE_ECHO_SOCKETIO_URL` and `VITE_ECHO_MCP_URL`.
- **The sample collection is there on a first visit to the web app**, and covers
  more: every common HTTP method, two kinds of form, a bearer token, a GraphQL query and mutation, a gRPC call
  and stream, SSE, WebSocket, Socket.IO and MCP. Each item has a test script, and
  several have a pre-request script. It brings its own environment, which is chosen
  unless another one is in use. Deleting it is final. The desktop app and
  anyone who has finished or skipped the welcome screen don't get it by themselves.
- **A folder collection opens even when some of its files cannot be read**
  (desktop). A conflict marker or a slip in a hand edit no longer keeps the whole
  folder closed. The sidebar lists each damaged file with its line and reason
  until it is fixed, then the request appears by itself. Restura never writes,
  deletes or commits such a file, and the open tab of its request keeps working.
  `restura run` still fails, and now also names request files that are valid YAML
  but not valid requests, and unreadable `_folder.yaml` files, instead of
  leaving them out (ADR 0008 amendment, 2026-12-24).
- **Cookie manager**: a **Cookies** dialog shows the cookies Restura keeps from
  responses, grouped by domain, with search and masked values. Add (or paste a
  `Set-Cookie` line), edit, delete, clear a domain, the expired ones or all, with
  undo. For the open request it lists which stored cookies are sent and why the
  site's others are not. Open it from the request's tabs, the response Cookies
  tab, the command palette or **Settings → Requests**. On the web and self-host
  the jar stays in memory only.
- **Larger responses and Send and download** (ADR 0050): the desktop app reads
  HTTP responses up to 50 MB instead of 10 MB, or up to 200 MB with **Settings →
  Requests → Response size limit**. `restura run --max-response-size` and
  self-host's `MAX_RESPONSE_MB` do the same; the hosted web proxy keeps 10 MB.
  The arrow next to **Send** on desktop adds **Send and download**, which
  streams a response of any size to a file with progress and Cancel, and never
  leaves half a file or saves an error page. A very large body opens with its
  first part, so the window stays responsive.
- **Response variables**: set a variable from an HTTP or GraphQL response with
  an expression such as `res.body.token`, no script needed (**Scripts →
  Response variables**). Keep the value for the session, or save it to the
  active environment or the collection. Works in single sends, collection runs
  and `restura run`, reads and writes Bruno's post-response variables (`.bru`
  and OpenCollection YAML), and is reported as not exported to Postman or
  Insomnia. The Bruno import now also names request variables and assertions it
  cannot keep.
- **Per-message assertions for Socket.IO, MQTT and Kafka** (#936): the
  WebSocket frame-assertion script now runs on received Socket.IO events
  (args as a JSON array, event name in `pm.response.headers`), MQTT messages
  (payload; topic, QoS, retain, content type as headers) and consumed Kafka
  records (value; record headers plus `kafka-topic` / `-partition` /
  `-offset` / `-key`), with a pass/fail badge per message and per-test
  results for the selected one. One shared runner keeps the sandbox limits
  identical (no variables, 256 KB cap, 50 queued per connection). The script
  is saved with the connection and with collection presets, round-trips
  through OpenCollection and is reported as not exported to Postman. Not run
  by the CLI or the collection runner.
- **Collection sync and sharing** (ADR 0047), opt-in and off by default behind
  one **Settings → General → Collection sync & sharing** toggle (shown while
  the `collections.sync` kill switch is on; Electron main enforces the same
  gate). No account, and Restura never holds a collection it can read:
  - **Folder sync** (desktop): keep a collection in an iCloud Drive, Dropbox,
    OneDrive, Syncthing or Nextcloud folder; conflict copies are detected and
    resolved with the structured 3-way merge.
  - **Git Sync** (desktop): one button in the Git dialog commits collection
    files, fetches, merges and pushes, and refuses to commit or push inline
    secrets.
  - **Share links**: end-to-end-encrypted links (AES-256-GCM, key only in the
    URL fragment) stored by `/api/share` on Cloudflare R2 (`SHARE_BUCKET`) or a
    self-host filesystem store (`SHARE_ENABLED`, `SHARE_DIR`,
    `SHARE_MAX_CREATES_PER_DAY`), or exported as an encrypted share file.
  - **S3 bucket sync**: sync a collection to an S3-compatible bucket you own,
    with optional client-side encryption (on by default); web and self-host
    sign through `/api/sync/s3`.
- **Scripts for SSE and MCP in the app** (#899): the SSE and MCP tabs have a
  **Scripts** bar with the pre-request / test script editor and the last
  run's test results. SSE **Run** captures the stream for 5 s (the request's
  event filter applies), then runs the test script with
  `pm.response.messages`, as `restura run` does; collection runs now run SSE
  items the same way. MCP tool calls, prompt gets and resource reads made from
  the tab run the request's scripts over the tab's live session.
- **`restura import`** decrypts a share link or share file to OpenCollection
  YAML (`--key` / `RESTURA_SHARE_KEY`, `--force`).
- **`restura run` remote sources**: a share link, and
  `s3://bucket/[prefix/]collectionId` (read-only pull; `--s3-endpoint`,
  `--s3-region`, `--s3-path-style`, `--s3-require-encryption`, the AWS
  credential chain, `RESTURA_SYNC_PASSPHRASE`).
- **`restura://share` deep link** opens an encrypted share link in the desktop
  import review.
- **Desktop secret variables in Socket.IO, MQTT and Kafka** (#890). A
  `{{variable}}` stored in the OS keychain or an external secret manager can be
  used in connect fields and sends (Socket.IO URL, query, headers, handshake
  auth, emits and acks; MQTT broker URL, client ID, username, Last Will,
  publish topics, payloads and properties; Kafka brokers, SASL username and a
  produced message's topic, key, value and headers). The app never reads the
  value: Electron main puts it in just before the wire and removes it from
  everything sent back. The Socket.IO page no longer says key/value auth and
  query rows are sent as typed: they resolve `{{variables}}`, as they already did.
- **Session token for AWS Signature auth**, sent as `X-Amz-Security-Token` for
  HTTP and gRPC in the app and the CLI, and kept by the Postman, Bruno,
  Hoppscotch and OpenCollection importers and exporters.
- **Mock server**: pages on localhost can call it, with CORS preflight.

### Changed

- **Importing a `.http` file follows its tools more closely.** Comments between headers
  no longer become headers or end them, `> ./handler.js` is no longer sent as the body,
  `# @no-redirect` and `# @no-cookie-jar` are kept, `GRAPHQL` requests import as GraphQL,
  and `GRPC` or `WEBSOCKET` requests are named instead of imported as an HTTP method.
- **OpenCollection files hold OAuth 2.0 settings under the standard names** (`flow`,
  `accessTokenUrl`, `callbackUrl`, `credentials`, `resourceOwner`), so other tools
  can read them. Files that Restura exported before still import, and a folder
  collection's request file changes only when its auth is edited, or when a save
  takes a plain-text secret out of it. Restura and `restura-cli`
  1.33 and earlier don't read these names: update them before they open a new file.
- **The public echo server has firmer limits**, which make it harder
  for one visitor to use it up: on body and reply size, WebSocket and Socket.IO messages, and how long a
  connection stays open (`echo/README.md` lists them). It no longer logs requests.
- **Rate limits count an IPv6 /64 network as one client**, on the web proxy, the
  self-hosted server and the echo server. Before, each address had its own limit.
  The block after repeated wrong proxy tokens covers the network too.
- **The public echo server is ready for native gRPC.** It has the same testing aids
  as the local gRPC servers (`FAIL_*` statuses, `SLOW_<ms>:` streams, `x-echo-*`
  metadata) and returns `UNIMPLEMENTED` for an unknown method instead of the HTTP
  echo. The echo server and the local gRPC servers now offer reflection `v1` only.
  Restura still falls back to `v1alpha` for servers that have nothing newer.
- **The public echo server and the local test servers follow current specs.**
  GraphQL answers with `application/graphql-response+json` and the status codes of
  GraphQL over HTTP. The echo server's AI endpoints reply with one JSON message
  when a request does not stream. The local sign-in server signs tokens with a published RS256 key and
  takes PKCE with S256 only, and Digest also comes with SHA-256.
- **The local stack's `client.p12` opens in the CLI.** It used an encryption that Node
  refuses. The local certificates are also renewed once they expire.
- **The + in the tab strip asks which protocol to open.** It used to open HTTP at
  once, with the other protocols behind a small arrow beside it. The New request
  shortcut (`Cmd/Ctrl+N` on desktop, `Alt+N` on the web) still opens HTTP directly.
- **Glass design across the app.** Panes, tabs, fields, menus, dialogs, Settings
  and AI Lab now share one translucent glass style in the light and dark themes,
  over the same blue gradient as restura.dev. Panes turn solid when the system
  asks for reduced transparency or more contrast. Exported HTML documentation
  uses the new palette. The rules are in `docs/agents/glass-ui.md`.
- **Insomnia and Bruno gRPC / WebSocket requests import and export natively**
  ([#909](https://github.com/dipjyotimetia/restura/issues/909)). Insomnia v4
  and v5 `grpc_request` / `websocket_request` and Bruno `grpc` / `ws` requests
  now import as Restura gRPC requests and WebSocket connections instead of
  plain HTTP, and the Insomnia and Bruno exporters write them in each format's
  own shape (with the `.proto` file) instead of non-runnable stubs. What a
  format can't carry, such as a missing `.proto`, extra Bruno messages, or
  gRPC deadlines on export, is named per request in a warning. Socket.IO and
  other kinds without a native mapping still import or export as HTTP / stubs
  with a named warning. The MCP `import_collection` tool now shows the import
  warnings on its approval card and in its result.
- **Store upgrades are step by step and tested against every released
  version.** Collections, history, settings, request tabs, environments and
  AI Lab now upgrade through one small step per version on the shared
  persistence factory instead of one migration each, and a fixture of every
  released version of those stores is loaded in the test suite on each run, so
  a future change that breaks an older user's saved data fails CI (ADR 0014
  amendment, 2026-12-10).
- **Contributors: new production files are capped at 600 lines** (was 800).
  `npm run architecture:check` pins the 72 files already above 600 at their
  current size; each may only shrink, and leaves the list once it fits (ADR
  0028 amendment, 2026-12-11).
- The Kafka, MQTT and Socket.IO session managers share their connect-attempt
  tokens, inbound message batching, listener binding and desktop connect /
  disconnect sequence through `src/lib/shared/streaming/sessionLifecycle.ts`,
  the renderer counterpart of the Electron `StreamRegistry`. No behaviour
  change.
- **Platform checks go through the capability registry.** Renderer code that
  asks whether the current Target can do something (Kafka, MQTT, the AI
  assistant and AI Lab, MCP server mode, the capture bridge, the OS keychain
  banner, WebSocket ping and permessage-deflate, and the existing
  `isCapableHere(…, isElectron())` sites) now calls `hasCapability('<key>')`
  from `src/lib/shared/capabilityHere.ts`, so the answer comes from the same
  row as the "Desktop only" badges and `docs/CAPABILITY_MATRIX.md`. No
  behaviour changes on web, self-host or desktop. A new architecture ratchet
  caps `isElectron()` calls in `src/` (112, down from 150) and may only go
  down (ADR 0017 amendment, 2026-12-11).
- **Smaller web entry chunk.** Every protocol except HTTP now registers a light
  entry (metadata, defaults, variable injection, tab connection binding) and
  loads its runtime on first use: the gRPC (protobuf codecs, Connect /
  gRPC-Web), GraphQL, MCP, SSE and WebSocket runners, and the WebSocket,
  Socket.IO, SSE, Kafka and MQTT connection managers. The desktop-only update
  and keychain banners and the AI Lab agent runner no longer ship in the web
  entry either. The entry drops from 849 kB to 728 kB (brotli, as
  `npm run size` measures it), and the `.size-limit.json` budget goes from
  850 KB to 745 KB.
- **Each MCP tab has its own connection.** Results, log, events and roots
  belong to the tab, and roots are saved with the request.
- `{{variable}}` suggestions can be chosen from the keyboard, and the auth type
  of a collection or folder can be changed.

### Removed

- **Load testing**: the load test dialog, its command palette entry and the load test
  runs in the Runs panel are gone, on web and desktop. To repeat requests, use a
  collection run with several iterations, in the app or in the CLI.
- **The local mock server** (desktop), with the routes it generated from history and
  from an attached OpenAPI spec. The spec still validates responses.

### Fixed

- **OpenCollection export keeps environment variables as they are.** A variable that was
  switched off came back switched on, and its description was lost. One whose value is
  left out because of its name, such as `password`, is now marked secret. The export also
  no longer changes the open collection.
- **A response over the size limit no longer ends `restura run`** with
  `Controller is already closed`. The request fails with its message, and the run goes on.
  The desktop app had the same fault.
- **Importing an OpenCollection file keeps its OAuth 2.0 settings.** The grant type,
  redirect URI, refresh token, expiry, device authorization URL, issuer, and username
  and password were in Restura's own exports but were lost on import. Files from other
  tools, which use the schema's `flow`, `accessTokenUrl`, `callbackUrl` and
  `credentials`, now fill in the same settings. `restura run` reads them too: it
  refreshes an expired token. A request without a token whose file names another
  grant than client credentials is now refused with a message, where the CLI used to
  ask for a client-credentials token: set its access token from a variable.
- **Get access token works with the grant type shown by default.** A new OAuth 2.0
  setup showed **Authorization code**, but the button asked for a client ID and a
  token URL that were already filled in until the grant type was picked again.
- **Deleting a collection also deletes the Arazzo files imported into it**, with
  the broker passwords and key passphrases saved for them (desktop). They stayed
  behind, out of sight. The question before the delete now counts them, and
  **Undo** brings them back.
- **A Git merge no longer loses a teammate's work without a word** (desktop).
  **Unstage** and **Discard** are gone while a merge is open, a file with
  conflict markers cannot be staged, and a merge commit is refused while one is
  left. A request that one person deleted and the other changed can now be
  deleted in the resolver, and a merge that conflicts in `opencollection.yml`
  can be finished after a restart.
- **Git merges ask less.** Two people adding requests no longer conflict in
  Restura's own `.restura-managed-files.json`, nor in where workflow steps sit
  on the canvas, and a request added to a folder the other person renamed goes
  into the renamed folder.
- **Git Sync commits workflows** saved next to the collection. One workflow used
  to block Sync for good.
- **Branches such as `fix/#123` or `renovate/foo@2`** can be switched to, merged,
  pushed and synced. Every name Git allows works.
- **A Git remote that does not answer** no longer leaves a dialog that says
  "Detached HEAD, working tree clean": it says that Sync is still running and
  offers **Cancel**, and a time-out is reported in words. Smaller fixes: conflicts
  name the variable or header, merge commits leave out Git's `# Conflicts` note,
  and a detached HEAD is no longer listed as a branch.
- **Bucket sync follows renames.** A folder renamed on one device and edited on
  another used to split in two, the second without its auth and variables, or ask
  whether to delete the request. Open tabs stay linked to their requests.
- **Bucket sync: taking the remote version keeps your own secrets** where nothing
  about them changed, and says which ones you have to enter again. The only way
  to keep a token used to be **Keep local**, which undid the other person's
  changes for everyone. A wrong clock and expired credentials get their own
  messages.
- **Resolving a cloud-drive conflict copy asks once.** A second question about
  "unsaved local changes" that nobody made could undo the choice. An edit made
  while the first question is open is no longer lost.
- **A folder collection's menu shows Git… and Sync to disk right after a start**
  with an unreadable root file.
- **A folder collection keeps `{{variable}}` in auth fields.** `{{token}}`,
  `Bearer {{token}}` and the like are saved, exported and synced as typed. Every
  save used to blank them, for the whole team, and Git Sync refused them.
- **A save changes only the files you edited.** Hand-named files keep their name,
  untouched files keep their comments and layout, and an edit keeps `tags`, `docs`
  and other keys Restura does not know. No second copy of each request after a
  crash, and no new file name that Windows refuses (`con.yaml`).
- **Closing "File changed on disk" loses nothing.** **Sync to disk** no longer
  overwrites a teammate's version, and the sidebar offers the question again. It
  is not asked because of a token that the files hold too, and does not claim
  that files changed when only your own edits were unsaved.
- **"Keep local" variables survive a pull, an outside change and a restart.**
- **"No Auth" is remembered** when there is nothing to inherit yet, so a
  collection's credential is not sent later.
- **A folder whose settings cannot be read no longer sends the collection's
  credential** from the requests in it.
- **Collections on a mounted drive, share or USB stick can be saved**, and a
  read-only folder or a full disk is reported in plain words. A folder that was
  moved or unplugged says so, with **Locate…**. Once it is back, Restura loads
  what others changed there, or asks, before it saves again.
- **OAuth 2.0 logins with rotating refresh tokens** no longer end by themselves
  (Auth0, Okta, Entra). Sending two requests at once, running a collection, a
  second GraphQL run or cancelling a send could spend a refresh token twice or
  lose the new one. A login is now refreshed once at a time and saved wherever it
  is kept, also when the send is cancelled. A request with a login of its own
  leaves the collection's alone, an unsaved change in a tab leaves the saved
  request alone, and requests that share a login but ask for different scopes
  each keep their own access token.
- **OAuth 2.0 for gRPC, WebSocket, SSE and MCP** refreshes an expired token before
  connecting, as HTTP does.
- **OAuth 2.0 Client Authentication**: the client ID and secret can go in an HTTP
  Basic header; imports and exports keep the choice. Token endpoints that answer
  with a form or an error page are read or named by their status.
- **Cookies on redirects** are picked again for the URL of every hop, so a login
  that crosses paths, hosts or http to https keeps its session. A cookie whose
  `Domain` is the IP address or one-word host that sent it is kept.
- **AWS S3**: object keys with `(`, `)`, `+`, `=`, `:` and the like are signed
  correctly.
- **Query names without `=`** (`?wsdl`, `?acl`) are sent as typed.
- **Form-data fields** keep an imported `Content-Type`.
- **Error answers over the response size limit** show their status, headers and
  first part instead of "Response too large".
- **Clearer failures**: an expired certificate and one for another host have their
  own advice, a body that breaks off or cannot be decompressed says so with the
  status, a server's own reason phrase is shown, and an SSE answer that is a page
  or an error shows its text.
- **Proxy in request settings**: turning on **Override global settings** no longer
  copies the global proxy into the request.
- Smaller fixes: an unrequested `100 Continue` is skipped (desktop); XML and HTML
  use the encoding they name; `*.localhost` reaches this computer everywhere;
  WebSocket and SSE connects to this computer no longer ask about unencrypted
  credentials; SSE reconnects wait instead of failing at the app's connection
  limit; the console keeps large and decimal numbers in JSON bodies as sent; long
  download names are cut to what file systems accept; long names no longer push
  the status out of the run list.
- **gRPC through a proxy works.** On desktop many calls, with some servers all
  of them, ended in "Premature close" although the server had answered.
- **gRPC streams**: a call keeps running while a tab of another protocol is on
  screen. The stream message box fills in `{{variables}}`, starts with the
  request's message and names keys it leaves out. Every gRPC field now fills in
  `{{$guid}}`, `{{$randomInt}}` and the like, which were sent as written. The server's status message
  is shown whole ("No courier at this address" used to end at "No courier"), a
  discovery stays with its own tab, and metadata rows that are never sent say so.
- **Restarting keeps the message of a WebSocket, Socket.IO, Kafka or MQTT tab**,
  and an MQTT tab's subscriptions. Saving after a restart used to replace the
  saved message with an empty one.
- **An SSE run answered with something other than an event stream** (a page, JSON,
  or 204) finishes with its status and no events on desktop and the web, as in
  `restura run`. A GraphQL subscription over SSE answered that way fails and says
  what came back.
- **The approval card for an agent's send** shows the `Content-Type` of each
  form-data field.
- **Streams and MCP say what went wrong**: an SSE or MCP address that answers
  with a web page or some other API's JSON is named as such, an SSE refusal
  shows its body once, a Socket.IO refusal shows the server's `data`, and a
  Socket.IO integer too large to send exactly is pointed out. Frequent SSE
  reconnects no longer run into Restura's own limit, and connecting to this
  computer over `ws://` or `http://` no longer asks about unencrypted
  credentials.
- **Workflows are honest about failures.** A failed `pm.test` or a script that
  throws now fails the workflow step, in the app and in `restura workflow run`
  (which now runs scripts and response variables), with the test's name in the
  error; `try` / `catch` can handle it. Workflows that passed over failing tests
  before now fail. A step's own time limit can be caught too, all bindings are
  checked before the first request, `${.list.body.items[0].id}` works, requests
  appear in the Console, and the CLI prints the workflow's output.
- **Workflow graph.** Requests, values and waits can be put into a For each, Try,
  Condition or Sequence, and the inspector shows what runs inside.
- **Arazzo.** An HTTP step without `successCriteria` fails on a status outside
  200 to 299 instead of passing on a 500, JSONPath criteria written as in RFC
  9535 match (paths that worked before keep their result, with a warning where
  the RFC reads them another way), closing the run dialog no longer leaves the
  run going unseen, and CLI reports count a recovered step as passed.
- **Load tests** no longer count Restura's own request limit as server errors or
  block the next Send, and ask before closing throws a run away.
- **Collection runs.** `{{$guid}}` and the other dynamic variables are filled in,
  `pm.iterationData.get` keeps the types of a JSON data file, a run of thousands
  of requests no longer slows down the window, exported JUnit and HTML name the
  iteration and the failed test, and the same CSV gives the same rows in the app
  and the CLI. A line break in a variable is sent as `%0A` in a URL.
- **Scripts.** `setTimeout`, `console.debug` and friends, `pm.test.skip`,
  `replaceIn` and the old `responseCode` globals work, `console.log` shows `NaN`,
  `Map` and `Set`, endless recursion is a readable error, and error lines count
  from the script they are in.
- **`restura run` reports** name the failed tests in the live and HTML output,
  show skipped requests as skipped, and give a request without a response the
  status 0 instead of 502 or 504.
- **AI.** More than six models in the Playground wait their turn, a base URL may
  end in `/v1`, evals wait as long as `Retry-After` asks, the agent suite builder
  sets the task and the model, Arena no longer ranks a model that never answered,
  redaction keeps JSON valid, and a stopped chat reply says so.
- **Mock server** says which routes only answer with a placeholder, and answers
  `HEAD`.
- **Long names and long lists stay on screen.** The buttons of a dialog about a
  request with a long address could lie outside the window, and menus with many
  environments or folders ran off it. The environment menu has a filter when
  there are many.
- **Keyboard.** Closing a dialog gives the focus back to where it was. Ctrl/Cmd+K
  works inside code editors, Alt+1–6 while typing in a field, Ctrl+= zooms in
  without Shift, Ctrl/Cmd+Enter sends right after a click on a tab, and menu items
  and shortcuts work from AI Lab. New Request, Reopen
  and Import wait while a dialog is open.
- **Right-click a field for Cut, Copy, Paste and Select All** (desktop), and the
  Edit menu's Undo, Redo and Select All work in code editors.
- **Command palette**: typing the name of an action runs it, not a request that
  happens to hold the same letters. What is typed right after opening it no
  longer lands in the field behind it.
- **Settings filter** finds every setting by its name.
- **URL bar.** Parameters are sent in the order shown, spaces at the end of a
  value are kept, a parameter without a value reads `flag=` as it is sent, a URL
  wrapped over two lines pastes as one, and the first click into a new tab's
  example URL selects it.
- **Compare with previous response** lines up long bodies, and compares a body
  that history kept only the start of with the same part of the new one.
- **Clearer messages**: blocked private addresses, timeouts and TLS limits name
  the setting that helps; SSE says when the reply is no event stream; Import and
  Open from folder say what they expect.
- **Sidebar.** Folders deeper than three levels are told apart, History shows the
  query, full names show on hover, collections have a right-click menu, and
  **Move to folder** can take a request out of its folder. WebSocket and
  Socket.IO tabs take the title of their address.
- **"No Auth" stays "No Auth" in files.** A request imported from Postman with
  an explicit "No Auth" lost that when its collection was saved to a folder,
  exported as OpenCollection or synced, and after a reload it sent the
  collection's credential. It is now written into the request's own file, for
  folders too, and an auth type Restura cannot sign (hawk, jwt, …) stays
  refused after a reload instead of falling back to the credential above it.
- **"No Auth" requests are sent**, with no credential, as in Postman. They used
  to be refused below a collection or folder with auth. The **Auth** tab and
  the folder settings now offer **Inherit** and **No Auth** side by side, for
  every protocol that inherits auth, and `restura run` and the VS Code
  extension's Send follow the same choice. A hand-written `auth: { type: none }`
  in an OpenCollection file means "No Auth" now; it used to inherit. Agents
  connected to Restura's MCP server can read and set the choice too.
- **MCP server: swapping a request's credentials asks first.** With
  **Auto-approve edits** on, an agent could replace the credentials a request
  sends without an approval card, as long as the host stayed the same.
- **MCP server: the approval dialog shows what is really sent.** The dialog for
  an agent's send or collection run ignored folder variables, so when a folder
  variable set the host it named a different one from the host the request went
  to. It also left a variable inside another variable's value unresolved. Both
  dialogs now resolve text with the run's own variables. A send also shows its
  query, headers and body, with secret variables and credential values hidden.
- **A script can no longer freeze the window.** Pre-request and test scripts,
  response variables, message assertions and AI Lab script scorers run on a
  thread of their own. An endless loop used to lock the whole app for its 5 s
  limit; now the window stays usable, and Cancel, or Stop on a collection run,
  load test or workflow, ends the script at once. Load tests of a request with
  scripts are also smoother, and usually faster.
- **Message assertions**: closing the editor with Escape saves the script. It
  used to show the edit but keep running the old one.
- **Cookies on IPv6 hosts** (`http://[::1]:3000`) were stored but never sent
  back. A cookie a script sets with `rs.cookies.jar().set(url, …)` now goes to
  the URL's directory, as in Postman and RFC 6265: set at `/login`, it used to
  be sent to `/login` only, and setting it again replaces that older cookie.
  Writing a domain with a leading dot or in capitals no longer makes a second
  copy of a cookie, and one damaged stored cookie no longer affects the others.
- A large response no longer holds the window up while the console masks secrets
  in it, and history and the console no longer keep the whole of it in memory.
- A script that reads a response body too large for the sandbox is told so. It
  used to get an empty value and fail with "not valid JSON".
- **Per-request certificates are saved.** The client certificate and CA
  certificate switches in a request's Settings tab were dropped on every edit,
  so they never reached the request, and choosing the PEM format turned the
  client certificate off again. The CLI dropped them from legacy
  collections too. History, sync and redacted exports leave out the
  private key, `.pfx` bundle and inline passphrase.
- **Browser capture extension**: passwords and other secrets are now redacted by
  field name in form, multipart, JSON and URL data (one with punctuation could
  be kept as plain text before), and a redacted JSON body stays valid JSON.
  Requests from workers and cross-origin frames, cookies and binary frames are
  captured. A large capture no longer leaves the debugger attached, and an
  unusual status code no longer blanks the panel. The panel gained Start and
  Stop, and exports what its filters show. Needs Chrome 125 and no longer asks
  for the `tabs` permission. A second Send to Desktop no longer replaces one
  still waiting for review. A new capture adds to the list instead of replacing
  it, event streams export as SSE requests, and binary request bodies keep
  their bytes in OpenCollection and HAR exports.
- **Binary request bodies** are kept when a request made in the app is exported
  to OpenCollection, and when a HAR file holds one as base64.
- **VS Code extension**: running one request in the Test Explorer runs only that
  request (it could also send others with a similar path). Send uses inherited
  auth, folder variables and the env file, supports GraphQL, and names
  unresolved variables. Send has an environment picker and a Cancel button,
  and connects only to the address it checked. Test runs follow the private-IP
  setting.
- UI/UX and correctness fixes from a multi-area review (#1422).
- **State no longer follows you between broker and MCP connections**: a Kafka
  transaction or producer stream shows only on its own connection, the Kafka
  admin panel and MCP roots panel reset on a switch (with their typed delete
  confirmations), and a Kafka or MQTT connect that finishes after a tab switch
  keeps the password typed in the other tab.
- **Deleting a consumed Kafka topic** ends the subscription with an error on
  desktop and in CLI workflows (the updated Kafka library otherwise stays
  silent).
- "Jump to latest" appears for new rows once a stream log is full, and a
  workflow's end node updates as soon as an output is added.
- **Desktop error reports send less**: the Sentry scrubber now removes Windows
  user folder names written with escaped backslashes (as electron-updater's
  signature error does), drops element labels from click breadcrumbs (they held
  collection names and request URLs), and keeps only coarse device and app
  details (no CPU model, memory, GPU, screen, locale, time zone, boot or app
  start time). The privacy page now lists what a desktop report contains.
- **Collections and tabs.** Open tabs follow folder reloads and bucket pulls,
  and reopened or duplicated tabs keep their collection's variables and auth.
  Requests imported from Postman that inherit auth follow the collection's
  later changes. A row still being typed in a table is kept by shortcuts,
  menus and quit.
- **Number fields** can be cleared and retyped. One left empty goes back to
  its value from before the edit, not to the last digit that was deleted.
- **Pasting another URL** no longer gives a new query parameter the description
  of an old one that happened to have the same value.
- **Workflows.** A transport error or a status outside 2xx fails the step, a
  JSON response is readable by field (`${.login.body.token}`), script variable
  writes reach later steps, `pm.execution.skipRequest()` skips the step, and
  the run dialog shows why a run stopped.
- **Collection runs** show stop and failure reasons, and saved GraphQL
  subscriptions are skipped with a reason in the app and the CLI.
- **GraphQL variables** holding a `"` or `\` no longer break the request, and a
  saved request with a bare `{{token}}` in its variables runs.
- **gRPC** calls work with Node servers whose protos have imports and, on
  desktop, with Connect servers that only speak HTTP/1.1.
- **MCP.** Expired sessions are renewed, server results and error codes are
  kept as sent, argument forms follow `$ref` and optional fields, and AI Lab
  agents can use the stdio server of an open MCP tab. `restura run` warns that
  saved roots are not sent.
- **Bucket and Git Sync.** Bucket sync can be set up on desktop again, a
  passphrase that does not fit the collection in the bucket is refused when it
  is entered, Git Sync saves the collection to its folder first, and **Stage
  all** takes more than 1,000 files.
- **Scripts.** `csv-parse` and `Buffer` work, and response visualizer templates
  run on every target.
- **HTTP.** Digest auth works, Beautify and the JSON tree keep large numbers,
  desktop decodes raw `deflate` bodies, and TLS and proxy errors say what to
  do.
- **Browser sign-ins** (OAuth device code, MCP OAuth) can be finished and
  cancelled.
- **Clear all data and Restore** take effect on desktop.
- **Requests carry no tracing headers** (desktop). With crash reports on, the
  Sentry SDK added `sentry-trace` and `baggage` to every request you sent.
- **Damaged or unreadable saved data is announced** (desktop). Restura used to
  start empty without a word. It now says so, keeps the damaged files, and can
  restore the copy it makes at every start. The offer returns at every start until
  you restore the copy or continue without it.
- **Changes that cannot be saved are announced**, for example on a full disk,
  and are saved by themselves once there is room. Quitting before that asks first.
- **A damaged keychain-secrets or vault file** is named when it is replaced by an
  empty one, with where the original was kept.
- **Large imports** store every secret in the OS keychain when you ask for it, and
  say how many could not be stored. Beyond 600 they silently stayed in the collection.
- **`restura://` links** open the installed app on macOS and Linux. A collection
  link shows the collection, an environment link no longer switches your active
  environment, and a link that cannot be read says so.
- **Starting and stopping the desktop app.** Log-out, shutdown and `kill` save the
  last edits like Quit does; starting twice in a row opens one window; a data folder
  Restura cannot write to is named instead of nothing happening; a window no longer
  comes back with its title bar off screen.
- **Check for updates** says when this copy of Restura cannot update itself. It
  used to answer "You're up to date".
- **Privacy.** Clear all data and Secure delete also remove the request log, lowering
  **Max history items** deletes the entries over it within seconds, and Reset to
  defaults no longer turns crash reports back on or changes that number.
- After a crash right after Ctrl+S, the open tab shows the saved request.
- **Imports send what the other tool sends.** Bruno queries go out once instead
  of twice, with the URL's values, and a zip with a top folder keeps its collection settings. HAR
  uploads import as fields and files. Postman keeps the GraphQL operation name
  and the OAuth 2.0 header prefix, and a file that is no Postman collection is
  refused instead of imported empty. Insomnia keeps folder headers, token
  prefixes, large numbers and AWS, OAuth 1.0 and NTLM auth. OpenAPI follows
  `servers` of a path or operation, media types, parameter styles and large IDs.
  Hoppscotch content types and OpenCollection default headers are kept, and
  `.http` multipart, multi-line form and `Basic user password` requests work.
- **cURL import**: `--aws-sigv4` becomes AWS Signature auth. It used to send the
  secret key to the server as Basic auth. A copied `$ ` prompt or comment line
  above the command is fine.
- **Imports into the keychain** leave a value with a `{{variable}}` as it is. It
  used to be sent literally.
- **Report a bug** shows only the host of the URLs you called, since a path can
  hold a token, and leaves the screenshot out until you tick it.
- **Generated code** sends the same bytes as the app: large numbers, JSON with
  comments, API keys with `+` or `=`, several files with their types, empty
  headers, and auth over a header of the same name.
- **Arazzo workflows** use the defaults of their inputs, and a number too large
  to keep exactly is named in a warning.
- The restore preview counts global variables and names the data in plain words.
  A cURL export of the console goes on after a failed request. GraphQL requests
  export a complete OpenAPI example.
- **Long sessions stay fast.** Each send stores only its own history entry (with
  1,300 entries the window froze for over a second), and a shown response is freed
  when the next one arrives instead of staying in memory until a restart. After
  updating, an older version shows no history but does not change it.
- **Large collections and environments stay fast.** Folders of a collection with
  over 200 items start closed, open and closed folders are remembered across
  restarts, search draws the first 200 matches, the command palette 50 per group,
  and typing in a big active environment no longer lags.

## [1.21.0] - 2026-12-09

### Changed

- TypeScript/Zod best-practice pass across shared, worker, electron, cli and renderer (#1410).
- Update all dependencies to latest (#1418).

### Fixed

- **Stores across tabs and versions.** A row written by a newer build is loaded
  read-only in every store instead of being overwritten. Writes issued before a
  store's first read settles are dropped rather than clobbering the saved row,
  and a write in another tab now rehydrates the store (last writer wins).
  Rejected environments and workflows are set aside next to the store's row,
  encrypted where it is, and are recoverable from a backup export; startup logs
  say when any exist.
- **GraphQL schema cache** is keyed to the requesting tab's collection and no
  longer pruned by age.
- **CLI external-secrets config.** `--external-secrets-config` is validated with
  the desktop app's strict schema: unknown keys are rejected instead of dropped,
  a file holds at most 100 profiles, an Azure `vaultName` must be 3–24
  characters, and the optional `label` is accepted.
- **CLI MCP.** `clientInfo.version` in `initialize` is the CLI package version
  instead of a hard-coded `1.0.0`.
- **OAuth 2.0.** A token response without an `access_token` is rejected as an
  `invalid_response` error instead of being stored as a token.
- **Desktop IPC.** Validation errors shown in the app are readable messages
  instead of raw JSON issue dumps.
- **AI Lab Playground.** Prompt `vars` must be a JSON object of string values.
- **Environments.** A malformed persisted environment no longer resets every
  environment on load; it is set aside like other invalid rows.
- **GraphQL subscriptions (legacy WS).** A non-object frame fails the
  subscription with a clear error instead of throwing inside the socket handler.
- Zustand usage review: secret scoping, persistence safety, store bugs and re-renders (#1411).

### Security

- **Client-certificate key material is kept out of unencrypted storage.** On
  web and self-host, a per-request client certificate's private key, `.pfx` and
  inline passphrase are no longer saved in collections, tabs or history, and
  rows already on disk (including a restored desktop backup) are scrubbed and
  rewritten on load. **Remove stored certificate** now deletes the host's row.
  History no longer keeps a per-request client certificate on any platform,
  desktop included, like other credentials (#924); re-sending an entry uses the
  host or workspace certificate. Saved collections and tabs on desktop keep it.
- CLI: `restura run` and `restura workflow run` warn once, before anything is
  sent, when a request's saved client certificate has no private key (a bare
  `{ format: 'pfx' }` left by a web / self-host save included) and so goes out
  without mTLS; agent tools refuse such a request up front.

## [1.20.0] - 2026-12-06

### Added

- **Contract validation.** An OpenAPI spec attached to a collection now
  validates HTTP responses on send (a **Contract** tab in the response pane), in
  app collection runs (a violation fails the row) and in `restura run`
  (`--no-contract` opts out). The CLI reads inline and file specs only; it does
  not fetch URL-sourced specs or read folder-level overrides.
- **CLI runs WebSocket items** (#881), with `--ws-duration` and `--ws-messages`.
- **CLI reports list items it cannot run.** Kafka / MQTT / Socket.IO presets and
  placeholders appear as `skippedItems` in the JSON, JUnit and HTML reports;
  `--fail-on-skip` exits 1 if any item was skipped.
- The JSON report carries a `schemaVersion` (currently `1`); the contract is
  `docs/cli/run-result.schema.json`.

### Changed

- **UI/UX overhaul across protocols** (`docs/audits/ux-review-2026-12-05.md`).
  Every protocol editor now shares one full-width target bar, one primary
  action (Send / Run / Invoke / Connect / Stream, which becomes **Cancel**
  while busy, gRPC included) and one connection-status badge. GraphQL and SSE
  gain the auth-type picker. A single protocol picker (split **+** button,
  **Open as…**, welcome, palette) uses full names; method and protocol colours
  come from one token set, each protocol has its own hue and glyph. Tabs can be
  moved from the keyboard; the sidebar becomes an overlay below 1100 px.
  Socket.IO, Kafka and MQTT get code generation. Responses show a cancelled
  notice and a classified status-0 failure; streaming logs share one timestamp
  format and no longer flood screen readers; the JSON tree is keyboard
  navigable; over 100 form labels are now tied to their inputs. Settings drop the
  duplicate Theme control and rename Secrets to **Keychain secrets** (deleting
  a stored secret asks first); import errors persist and a mismatched file
  format is detected; the workflow **Bindings** tab is now **Inputs &
  variables**.

- **Backups are verifiable and can be encrypted.** Settings → Data now exports
  backup format v2: a SHA-256 manifest per store and an optional passphrase
  (AES-256-GCM, PBKDF2-SHA256). Restore shows a preview (items per store,
  persisted vs current version, pending migrations) and writes nothing if the
  passphrase is wrong or the file is tampered with or truncated. Older
  plaintext backups still import.
- The workflow, cookie, AI chat, eval-run, arena and file-collection stores
  persist through the shared migration factory.

### Fixed

- **CLI retries.** `--retry` no longer resends a non-idempotent HTTP request
  (POST, PATCH, …) after it may have reached the server: only a connection
  failure before sending is retried. Status-code and `4xx` triggers no longer
  match gRPC answers.
- **CLI.** Flat env files keep number and boolean values. WebSocket items honour
  `--insecure`, `--ca` and `--client-cert` / `--client-key`, and warn that
  `--proxy` is not applied. An asserted SSE non-2xx or gRPC non-OK answer can
  pass. The missing-variable guard ignores disabled rows, descriptions, scripts
  and inactive auth settings.
- **Postman scripts.** `pm.response.to.be.ok` is exactly 200 (`withoutContent`
  and `notAcceptable` added); `pm.environment` reads only the environment scope
  (single Send, collection runs and the CLI); a pre-request `pm.globals.set` reaches the request being sent;
  `pm.test(name)` without a callback is reported as skipped (Tests panel, CLI JUnit `<skipped/>`); `pm.response.responseSize` and
  `size()` added; `pm.cookies.jar()` methods accept Postman callbacks.
- Deleting a collection also deletes its collection-scoped environments.
- Insomnia import maps folder auth and scripts, and refuses to send a request
  whose own No Auth / disabled / unsupported auth would otherwise inherit an
  authed folder's credentials.
- **Server.** CORS exposes forwarded upstream headers; unknown `/api/*` routes
  answer a JSON 404 on the Worker as well as Node; a Cloudflare Access
  signing-key outage answers 503 without counting as a failed login; the
  upstream-proxy path de-chunks and decodes gzip / deflate / br replies.
- **SSRF guard.** `.local` / `.internal` / `.kubernetes` names follow the
  private-IP setting (cloud metadata stays blocked), and the `data:` /
  `javascript:` path check no longer rejects AIP-136 `:verb` paths.
- **Desktop.** A SOCKS proxy given in `HTTP(S)_PROXY` is rejected explicitly
  instead of being treated as an HTTP proxy or ignored.
- Resolve the 2026-12-03 full-codebase bug audit across renderer, Electron, CLI and Worker (#1395).
- Harden Electron local listeners and git prompts (#1402).

### Security

- **AI context is sanitised further** (#977). The request URL sent to a provider
  loses userinfo and fragment, query values become `[REDACTED]` and secret-shaped
  path segments (JWT, long hex, known token formats) are masked; hosts and other
  path segments are still sent. Response bodies, headers and tool outputs are
  fenced as untrusted data.
- **History is redacted at write time** (#924): literal credentials in headers,
  auth and the resolved URL are blanked when an entry is saved, keeping
  `{{var}}`-only templates. A v4 store migration scrubs entries saved earlier.
- **Web builds no longer persist WebSocket / Socket.IO / MCP credentials**
  (#928): handshake headers, Socket.IO `auth` / query / extra headers and MCP
  connection headers are blanked in browser storage and re-entered after a reload.
  Desktop keeps them in its encrypted store.
- **Breaking for self-host:** `WORKER_PROXY_TOKEN` must be at least 32
  characters; a shorter token makes every `/api` request return 503. Generate
  one with `openssl rand -hex 32`. Failed proxy auth is now throttled per
  client IP (10/min, then 429 for failing attempts only).
- The Node dev auth bypass also requires a loopback socket peer; the
  loopback-bound `docker-compose.local.yml` opts out with
  `DEV_BYPASS_ALLOW_REMOTE_PEER=true`.
- Production Worker enforces the shared Cloudflare rate-limit binding.
- Self-host serves the SPA with the same security headers as `public/_headers`.
- Desktop: git is resolved to an absolute path (never the repo folder on
  Windows), and network git commands refuse repo-configured credential helpers
  or askpass programs; renderer file access denies more code-execution paths;
  the mock server checks `Host`.
- Desktop outbound TLS prefers hybrid post-quantum key exchange
  (`X25519MLKEM768`), feature-detected.
- CLI warns when a collection disables TLS verification or replaces the CA;
  `--no-collection-tls-overrides` ignores those settings.
- Patched `cross-spawn`, nested `ws`, `glob`, `minimatch` and `engine.io`.
- Close a CodeQL shell-injection alert and a minimatch advisory (#1407).

## [1.19.0] - 2026-11-17

### Changed

- Add install paths and a local-first comparison (#1368)

### Fixed

- Refresh Claude action pins (#1359)
- Don't crash launch when the MCP node adapter is missing (#1361)
- Harden icon labels, native list buttons, and async UI states (#1363)
- Clear open Dependabot and zizmor alerts (#1362)
- Create v* release tags as restura-bot (#1366)

The generated notes list #1366. #1367 reverted that change in the same tag, so `v*` tags are not created as restura-bot.

## [1.18.1] - 2026-11-08

### Fixed

- Package MCP node runtime dependency (#1352)

## [1.18.0] - 2026-11-07

### Fixed

- Close illegal transitions in implicit state machines (#1348)
- Cross-app bug sweep (security, parity, importers, CLI) (#1349)
- Cross-app usability batch — HTTP, GraphQL/gRPC, streaming, collections, AI/MCP, app shell (#1350)

## [1.17.0] - 2026-11-07

### Added

- Desktop MCP control server for Claude Code, Codex and other agents (#1336)
- Serve in-app release notes from a static feed (#1343)
- Path variables, streamed-send scripts, desktop unary gRPC cancel, unhandled script rejections (#1344)

### Fixed

- Harden producer streams, transactions and consumer-group repositioning (#1337)
- Confluent-compatible Schema Registry serde for Avro, Protobuf and JSON Schema (#1335)
- Correct fallback, wire mapping, Any, CSP-safe .proto compile (#1338)
- Collection runner review — GraphQL dispatch, transport verdict, CLI parity (#1339)
- Upstream-proxy framing parity across Worker and Node twins (#1340)
- 55 bugs from a full-codebase review, each with a regression test (#1341)
- ~70 bugs from a second full-codebase review, each with a regression test (#1342)
- 19 bugs from an untangle-codebase audit (security, parity, persistence) (#1345)
- Scope Bruno export environments; redact credentials in history (#1346)

## [1.16.1] - 2026-11-02

### Fixed

- Explain a GitHub rate limit in the release notes panel (#1330)
- Pass io() the canonical connect URL (#1328)

## [1.16.0] - 2026-11-02

This release includes security fixes. No Docker image was published for 1.16.0.

### Breaking changes

- **`REQUIRE_CF_ACCESS` now verifies the signed Cloudflare Access JWT.** Set `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD`, or `/api/*` returns 503. Other SSO gateways no longer work through this mode: set `WORKER_PROXY_TOKEN` and have the gateway add `X-Restura-Proxy-Token`.
- **MCP servers that redirect need their final URL**, such as `/mcp/` rather than `/mcp`, on the Worker, self-hosted server and desktop app.
- **Desktop WebSocket and Socket.IO connections no longer follow redirects.**
- **A keychain or external secret on an SSE connection now refuses to connect**, including in workflows. Enter the credential inline.
- **A secret variable resolves only where it is written.** A variable that points to a secret now fails the send.

### Changed

- Deepen connect, Collection run, script, IPC, stream, Protocol and tree-edit modules (#1324)

### Fixed

- Stop auto-redirecting returning visitors from restura.dev to /app/ (#1320)
- Tighten variable resolution and saved credential handling (#1325)
- Verify Cloudflare Access assertions and stop following upstream redirects (#1326)

## Notes kept in this file before version headings were cut

These notes were appended under "Unreleased" as the work landed and were not moved when tags were cut. They overlap the releases above and earlier tags. They are not a second changelog.

### Added

- **Postman path variables** — HTTP requests keep `:name` path segments with a **Path variables** table under the query params (keys come from the URL; value, description and enabled are editable). Every send path fills them the same way at send time (`shared/protocol/path-variables.ts`: whole segments only, values percent-encoded as one segment, `/ \ ? #` always escaped, host / port / userinfo never touched): the app, collection runner, CLI and code snippets. Postman v2.0 / v2.1 / v3 import keeps `:id` and fills the rows from `url.variable` (no longer baked into the URL); v2.1 / v3 export writes them back and OpenCollection carries them as `type: 'path'` params. Secret-flagged and credential-named rows are counted and redacted on export like headers and query params.
- **Stop button for streamed HTTP responses** — a web SSE / NDJSON / JSON Lines send can be stopped from the streaming panel; Cancel, a new send on the tab, or closing the tab stop it too.
- **SSE request history** — each user-started stream writes one History entry when it first connects (not on auto-reconnects), redacted like HTTP.
- **Kafka saved produce templates** — named produces per connection (key, value, encodings, tombstone, headers, partition), stored unresolved, matching MQTT's saved publishes.
- **Code export for more protocols** — a shared **Code** dialog generates SSE (`EventSource`, `fetch` stream, cURL), WebSocket, GraphQL (cURL, `fetch`, `requests`), gRPC (`grpcurl`, `buf curl`) and MCP (cURL JSON-RPC, TypeScript SDK) snippets from the entries as typed — Auth-tab credentials are never included.
- **Unresolved-variable chip** — the HTTP URL bar shows **N unresolved** next to Send when `{{variables}}` won't resolve in the active environment (never blocks the send).
- **Load-run export** — the Runs panel exports load-test runs as JSON or CSV (the request itself is left out).
- **Settings search and Reset to defaults**, and a **tab overflow menu** (all tabs) with mouse-wheel scrolling of the tab strip.

### Fixed

- **Desktop store keys** — a plaintext fallback key is re-sealed into the OS keychain (same key, no reset) once one is available; a keychain-sealed key with the keychain unavailable fails closed for that session instead of resetting the store; Linux `basic_text` storage is reported as plaintext.
- **Desktop Git hardening** — Restura's Git runs with repo hooks and `diff.external` disabled and `safe.bareRepository=explicit`, and the renderer file API refuses paths inside `.git/` (ADR 0043). Hooks such as husky no longer run for commits made in Restura.
- **Eval-free JSON Schema in the renderer** — AI Lab `json-schema` / `tool-call` scorers, agent-suite graders and OpenAPI contract checks no longer use Ajv (blocked by the desktop CSP); contract checks normalise OpenAPI 3.0 `nullable` and boolean exclusive bounds.
- **Security boundaries** — desktop AI Lab telemetry refuses `env` credential refs (secret handles only; the CLI keeps env refs); self-host loopback upstream-proxy / WebSocket dials need `DEV_BYPASS_AUTH=true` as well as `ENVIRONMENT=development`.
- **Protocols and importers** — every Socket.IO connect uses a fresh Manager (`forceNew` kept but ignored); gRPC reflection walks the import closure on web too; Bruno GraphQL bodies and file rows, `.http` in-block `@var` lines, Postman environment number/boolean values and Insomnia v4 item ids import correctly; the CLI detects the `--data` CSV delimiter, prints script console logs in `live` / `json`, layers workflow variables like the app, and DNS-checks direct dials.
- **Streamed HTTP sends run scripts and write history** — on web, a send with a streaming `Accept` runs the pre-request script before anything is sent (including `pm.execution.skipRequest()`), and when the stream ends runs the test script against the captured stream text (capped at the response size limit) and writes a history entry; a stopped stream records neither. A running stream no longer holds Send for every tab.
- **Per-tab loading and streams** — HTTP loading / Cancel and SSE streams belong to their tab (background tabs keep streaming); closing a tab with a live connection asks first and live tabs show a dot.
- **Streaming logs** — WebSocket, Socket.IO, SSE, Kafka and MQTT logs stick to the bottom with a **Jump to latest** pill, show how many old messages the 1,000-message cap dropped, and share one Freeze control; Kafka and MQTT show connect errors inline, confirm connection deletes and produce / publish on Ctrl/Cmd+Enter.
- **gRPC builder** — uploaded `.proto` / descriptor-set services appear in the method picker (uploads first) and fill a request template; web disables Client / Bidi with a desktop-only hint; one Cancel; stream errors carry their status.
- **GraphQL schema** — Refresh always re-introspects (introspection only runs on an explicit click, since it carries the request's credentials), introspection errors show in the explorer with a "No schema — autocomplete off" hint, and the subscription Messages log gains search / filter / freeze / export / clear.
- **MCP arguments** — the invoke form renders `enum` selects, boolean switches, number bounds and schema defaults, with a Raw JSON mode; the transport selector is locked while connected.
- **Collections and history** — one keyboard-navigable tree (arrows, Home/End, F2, Delete, shift-click ranges); delete confirms name the item and its counts; deleting an in-memory collection offers Undo; history gets protocol filters, per-item delete and a confirmed Clear history; the runner explains why it can't close mid-run and offers **Stop & close**.
- **Import review** — full-tree request / folder counts, the first warnings, and **Keep both** / **Replace** on a name clash; success names the collection and the sidebar scrolls to it.
- **HTTP builder** — param / header removal and body-type switches to or from binary offer Undo (the other body is kept); URL errors say what's wrong; Scripts / Settings tabs are badged when set.
- **AI assistant** — a provider setup card names what's missing, the first saved key selects its provider, replies render as markdown with Copy / Retry, proposals show a before → after preview and Apply has Undo, and inline AI actions show disabled with a hint when no provider is configured. AI Lab shows pass@k readably.
- **Honest copy** — the MCP server approval dialog warns when **Redact responses** is off; an environment with sub-environments says it can't be deleted until they're removed; load tests show **Capped at …** and the runner enforces the same 100,000-request / 500-concurrency limits; SSE asks before sending credentials over `http://`.
- **`pm.execution.skipRequest()` on a single send** — a buffered send from the request page now honours it, like a streamed one: nothing is sent and no history entry is written.
- **Desktop cancels unary gRPC calls** — cancelling a unary call (or a collected server stream) sends `grpc:cancel-request`, so the main-process call is aborted and ends with `CANCELLED` instead of running to its deadline. Calls are scoped to the window that started them.
- **Unhandled promise rejections in scripts** — a rejected promise a script never handles is reported as `Unhandled promise rejection: <reason>` and fails the script, wherever it was dropped (`Promise.reject`, a throwing `.then`, `new Promise`, `pm.sendRequest` / `pm.vault` / `rs.judge` without a handler), in the app and the CLI. An `async` function's promise that is dropped without ever being awaited or chained is still not reported (quickjs-emscripten exposes no host rejection tracker).

### Changed

- **Centralised store persistence on the `createPersistedStore` migration framework** — the version-1 persisted stores (the WebSocket/SSE/Socket.IO/MCP/Kafka/MQTT connection stores plus `console`, `collectionRuns`, `globals`, `graphqlSchemas`, `protoFiles`) now build their zustand `persist` options from a declarative `MigrationDescriptor` via `src/lib/shared/persistence/createPersistedStore.ts` instead of hand-rolling them. This wires every adopted store to the shared migration runner (versioned `steps`, optional Zod `schema`, recoverable quarantine-on-failure, and migration telemetry) and gives them a consistent versioning seam. The factory gained two declarative options to make adoption behaviour-preserving: `legacyLocalStorageKey` (wraps the Dexie adapter with the localStorage one-shot import for graphql/proto) and `onRehydrate` (a post-rehydrate hook for per-record sanitisation, e.g. the console store dropping individual corrupt entries). The multi-version stores (collections, history, settings, request, environment, workflow, cookies) intentionally still hand-roll `persist` — adopting them requires decomposing their monolithic `migrate` into version-keyed steps, which is data-sensitive and done per store.

### Fixed

- **Self-host security** — every Node upstream fetch (HTTP proxy, gRPC, gRPC-Web, reflection, MCP, import, upstream-proxy dial) now dials the address it validated (no DNS-rebind window); JSON request bodies are capped while streaming (chunked bodies included; 64 KiB on the unauthenticated telemetry route); streamed replies drop the upstream `Content-Encoding` / `Content-Length` (the body is already decoded) and `access-control-*` headers; ECS, Alibaba and other metadata endpoints are blocked even with `ALLOW_PRIVATE_IPS`; loopback reached through DNS needs `allowLocalhost` like a literal; the dev auth bypass refuses any non-loopback `Host`.
- **HTTP send path** — the HTTP tab's GraphQL body type sends a `{query, variables}` envelope (and the variables editor saves); desktop returns response bodies byte-for-byte (no JSON re-serialisation: big integers, quoted strings and `null` survive) with the standard `statusText`; a streaming `Accept` (SSE / NDJSON / JSONL) on web renders as a live stream; an auth header replaces a same-name header row in any casing (app, Worker, desktop, CLI); OAuth 1.0a always signs form-urlencoded body fields; a 303 on `HEAD` stays `HEAD`; Ctrl/Cmd+Enter sends from inside the body and script editors; test scripts see the resolved URL and headers, as in the CLI.
- **Scripts** — top-level `await` works; `pm.test(name, function (done) {…})` waits for `done`; `pm.sendRequest` responses have `json()` / `text()` / `headers.get()`, callback errors fail the script, and Postman request objects (`body.mode`, header arrays) are sent correctly; a failed assertion is a failed test, not a script error; `pm.environment.unset` in a pre-request script reaches the request; `pm.variables.get` follows Postman precedence; gRPC, GraphQL and MCP single sends read and save collection variables; the CLI applies pre-request collection writes.
- **Import / export** — a `.http` file's first request (before any `###`) is imported; Bruno export no longer overwrites requests whose names collide; OpenAPI de-duplicates path/operation parameters, maps `Bearer` in any case and cookie API keys, and warns on unmapped schemes; cURL import accepts scheme-less and `{{var}}` URLs and follows shell backslash rules; the Python snippet sends text-only form-data as multipart; generated snippets keep the query string as typed.
- **Realtime and gRPC** — Disconnect during a pending Socket.IO, Kafka or MQTT connect cancels it (no hidden socket, no flip back to connected); desktop SSE accepts `Cookie` / `Origin` headers like web; gRPC-Web replies up to the 10 MB cap work on web and self-host; `google.protobuf.Struct` numbers beyond 2^53 stay numbers (int64 fields keep their digits); web Connect streaming applies the browser target guard; cancelling a unary gRPC call returns at once.
- **Desktop** — menu actions target the window they were used in; a collection folder picked in the dialog is allowed anywhere (system and credential folders still refused); path denylist matching respects separators; plaintext secrets are purged only after the encrypted write succeeds; a failed IndexedDB read can no longer overwrite stored data with defaults.
- **CLI** — JUnit reports failed assertions as `<failure>`; `--output` refuses two reporters writing one file; the stats reporter skips skipped requests; an empty `--data` file is an error; an unterminated trailing SSE event is dropped as in the app.

- **CSRF gate on `/api/*`** — every `POST /api/*` now requires `Content-Type: application/json` (`415` otherwise), checked before auth, so a cross-site page can't drive the proxy with a preflight-free `text/plain` or form POST. In the local-dev auth bypass a request whose `Origin` is neither same-origin nor in `ALLOWED_ORIGIN` is refused with `403` (`worker/app.ts`).
- **Loopback-only local compose** — `docker-compose.local.yml` (which runs `DEV_BYPASS_AUTH=true`) publishes on `127.0.0.1:${RESTURA_LOCAL_PORT:-3000}` only; `docker-compose.yml` documents that it publishes on all interfaces and needs `WORKER_PROXY_TOKEN` or Cloudflare Access.
- **SSRF special-use ranges** — `shared/protocol/url-validation.ts` now treats `192.0.0.0/24`, `198.18.0.0/15`, `224.0.0.0/4`, `240.0.0.0/4` (incl. `255.255.255.255`), Teredo `2001::/32`, local-use NAT64 `64:ff9b:1::/48` and IPv6 multicast `ff00::/8` as private, re-checks SIIT/NAT64/Teredo-embedded IPv4, and percent-decodes + NFKC-normalises opaque hosts on non-special schemes (`kafka://%31%32%37.0.0.1`). The self-host DNS guard accepts bracketed IPv6 literals, and the self-host WebSocket relay dials the validated IP (no DNS-rebind window).
- **HTTP query values sent as typed** — query rows are folded into the URL with minimal escaping: `+`, `:`, `,`, `/` and `%XX` go out unchanged and a space becomes `%20`. A pasted `%2B` is no longer stored as `+`. The `/api/proxy` `url` cap rises to 64 KiB.
- **Repeated params and headers kept** — repeated query keys are all sent in order; repeated header rows combine (`, `, or `; ` for `Cookie`) instead of last-wins.
- **RFC 6265 cookie jar** — `Max-Age` (wins over `Expires`; `<= 0` deletes), `Domain` must domain-match and not be a public suffix, host-only cookies, RFC default path, and a user `Cookie` header merges with the jar. Cookies set on each redirect hop are sent on later hops and stored against their own URL on the Worker, self-host and desktop (`finalUrl` / `cookieHops`).
- **GET bodies** — a body written on a `GET` is sent (desktop, CLI) or fails with an explicit `400` on `fetch()`-based hosts (Worker, self-host Node) instead of being stripped silently; an empty GET body sends nothing.
- **OAuth 2.0 token requests via the app transport** — Get Token, device code and auto-refresh go through the Worker `/api/proxy` or desktop HTTP IPC, so the SSRF guard applies, redirects aren't followed, and CORS / the desktop renderer CSP no longer block them. A keychain or external-store client secret/password makes Get Token refuse with a message and skips auto-refresh instead of sending a masked placeholder.
- **Auth fixes** — Basic credentials are UTF-8 encoded everywhere (non-Latin-1 characters threw); the shared and desktop AWS SigV4 signers now agree on path normalisation (S3 excepted) and header-value whitespace, and the desktop signer receives the session token; OAuth 1.0a builds its base string per RFC 5849 §3.4.1 over the exact wire URL.
- **Desktop fails on unavailable secrets** — a keychain handle that can't be resolved (auth, sign-at-wire secrets, mTLS passphrase, HTTP/SOCKS proxy and broker passwords) fails the request with "… is unavailable on this device" instead of sending without credentials. A script that adds a secret variable's value to a header it wasn't saved in is refused.
- **SSE refuses sign-at-wire auth** — SSE connects (app, workflows, CLI) with AWS SigV4, OAuth 1.0a, WSSE, Digest or NTLM are refused instead of streaming anonymously; the CLI treats unnamed events as `message`; `Last-Event-ID` is sent only on reconnects within a session.
- **CLI per-request TLS and proxy** — `restura run` applies an HTTP/GraphQL request's own TLS settings and HTTP(S) proxy on a dedicated connection, and refuses settings it can't apply (SOCKS, keychain/external passphrases) instead of sending differently. The per-request proxy is declared desktop-only for the web client (`http.proxy.perRequest`).
- **`pm.environment` persistence** — `pm.environment.set` / `unset` writes now persist to the active environment on single sends of HTTP, GraphQL, gRPC and MCP requests and to the run's environment during collection runs; desktop secret-handle variables are never overwritten, and a collection's script writing to a shared environment needs a one-time approval per collection. Pre-request writes made before a script error are kept.
- **`pm.request.headers` editable** — `add` / `upsert` / `remove` / `get` / `has` / `all` / `each` / `toObject`; pre-request header edits are sent on web, desktop and the CLI.
- **Script assertions** — `pm.test` awaits a returned promise (a rejection or a never-settling promise fails the test); `pm.response.to.be.*` work as chai-style properties, `to.not` negates, JSON assertions parse a text body, `to.have.status` accepts the status text; the default test template no longer fails on every response; the `pm`→`rs` migration leaves scripts that bind their own `rs` alone.
- **OpenAPI import** — requests use a `{{baseUrl}}` collection variable; relative servers resolve against the URL the spec was fetched from (remote and deep-link imports); multipart binary properties import as file fields without a boundary-less `Content-Type`.
- **cURL import semantics** — `-d` family data is form-urlencoded by default, `--data-binary` is sent verbatim, `--data-urlencode` encodes per curl, `-G` moves data to the query, `--json` sets JSON headers, value-taking options (`-A`, `-e`, `-b`, …) are mapped or consume their value, and query values are kept as typed. `--compressed` is still reported as unsupported.
- **Insomnia and Postman import** — Insomnia `{{ _.var }}` / `{{_['var']}}` references become `{{var}}` and the GraphQL envelope round-trips; Postman v2 folder variables map to folder variables and v2.0 path variables keyed by `id` are substituted.
- **Code generation** — generated Go, Ruby, JS (fetch/axios) and PHP snippets compile/parse (Go `body` redeclaration and unused imports, Ruby JSON bodies and `#{}`, JS string escaping, PHP `$` interpolation); curl sends empty header values as `Key;`; snippets include the default `Content-Type` the app sends.
- **gRPC** — reflection request templates are sendable (map fields as objects, one oneof member, `Any` as `{}`, 64-bit integers as `"0"`); int64 values typed as JSON numbers keep their exact digits; the web builder sends Connect requests with a saved reflection snapshot when reflection is unreachable.
- **GraphQL variables** — `{{vars}}` are substituted inside JSON string values (a `"` or `\` no longer empties the variables); invalid or non-object variables JSON fails the run/CLI item explicitly; the CLI merges `@defer` / `@stream` incremental responses.
- **Socket.IO / MQTT stuck states** — a refused Socket.IO handshake or exhausted reconnects end disconnected instead of stuck on Connecting/Reconnecting, and the URL query survives non-default namespaces and Query-tab params; an MQTT CONNACK refusal ends the connection instead of "reconnecting" forever. Desktop WebSocket sends report main's refusals and refuse text frames over 1 MB.
- **MCP control server redaction** — `get_history` filters match the redacted URL only (no secret oracle via filter + limit), `get_request` masks secret-named and token-shaped rows, and the `send_request` approval card shows inherited auth. MCP schema `minLength` / `maxLength` count code points.
- **AI** — an unpriced model reports unknown cost, never `$0` (the cost scorer fails); truncated provider streams are reported as errors; Gemini `thoughtSignature` is kept through tool loops; Anthropic model discovery follows pagination; the assistant's local providers get the same LAN carve-out as AI Lab.
- **Backup export/import and storage stats now cover every table** — `db.exportAllData()`, `db.importAllData()`, and `db.getStorageStats()` in `src/lib/shared/database.ts` hand-listed their tables and had drifted: only `clearAllData()` was kept current. Every table added after schema v5 (`console`, `graphqlSchemas`, `protoFiles`, `aiChat`, `globals`, `aiLab`, `evalRuns`, `arenaRuns`, `collectionRuns`) was silently omitted, so "Export all data" produced incomplete backups and the storage monitor under-counted records. All four methods now derive their table set from Dexie's live `this.tables` (excluding the internal `metadata` KV table), so future `version(N).stores(...)` additions are covered automatically. Backup format version bumped 5 → 6; import stays backward-compatible with older backups (records merge per table by key). This also closes the data-loss path the GraphQL/proto Dexie move opened.
- **GraphQL schema cache & proto registry now persist to encrypted Dexie** (see [ADR-0014](./adr/0014-zustand-persistence.md)) — `useGraphQLSchemaStore` and `useProtoRegistryStore` shipped without a `storage` adapter, so zustand persisted them to plaintext `window.localStorage`, contrary to ADR-0014 ("the legacy localStorage adapter has been removed"). On desktop their endpoint URLs and proto file bodies sat unencrypted at rest. Both now use the encrypted Dexie pipeline (the `graphqlSchemas` / `protoFiles` tables added in DB v7 that were never wired up). A new storage-layer helper, `src/lib/shared/legacyLocalStorageFallback.ts`, one-shot-imports any data previously written to localStorage — writing it into Dexie before deleting the plaintext copy — so the migration loses nothing. The `StoreName` source-of-truth union in `src/lib/shared/persistence/types.ts` was realigned with the `dexieStorageAdapters` registry (it was missing `mqttConnections`, `aiChat`, `aiLab`, `evalRuns`, `arenaRuns`, `collectionRuns`, `globals`).

### Added

- **GraphQL over HTTP: GET, `Accept`, `@defer` / `@stream`** (#885) — GraphQL requests now send `Accept: application/graphql-response+json, application/json;q=0.9` unless the user sets one. A URL-bar method chip switches between POST and GET; GET URL-encodes `query` / `variables` / `operationName` / `extensions` and is refused for mutations and subscriptions. The method persists on the request and round-trips through OpenCollection as `graphql.method`. `multipart/mixed` incremental responses (deferSpec=20220824 and the newer `pending`/`completed` format) are parsed by `shared/protocol/multipart-mixed-parser.ts` and merged by `shared/protocol/graphql-incremental.ts` into one result before test scripts and history see it. On the web each part renders as it arrives, through the Worker streaming pass-through, which now stamps `x-restura-proxy-stream` so the renderer can tell upstream replies from proxy errors. Streamed replies now also withhold headers the browser would act on against the Restura origin (`STREAM_FORWARD_DENY` in `shared/protocol/header-policy.ts`, e.g. `Location`, `WWW-Authenticate`, `Clear-Site-Data`, HSTS, `Alt-Svc`). They mask 3xx/401/407 to 200 and carry the real status and the withheld headers in `x-restura-upstream-*` side channels. The renderer transport fetches with `redirect: 'manual'` and restores the real status and headers before SSE, HTTP streaming or GraphQL consumers see them. Desktop shows the merged result once the response completes, because Electron HTTP IPC buffers.
- **Electron renderer-cleanup and pre-flight DNS guard** (see [ADR-0006](./adr/0006-electron-connection-and-dns-hardening.md))
  - `electron/main/connection-cleanup.ts` — idempotent `destroyed` listener dedupe (`bindRendererCleanup`) and walk-and-dispose helper (`disposeByOwner`) shared by every long-lived streaming handler (gRPC, MCP, SSE, WebSocket, Socket.IO)
  - `electron/main/dns-guard.ts` — `assertHostnameSafe` / `assertUrlHostnameSafe` close the SSRF gap for transports without a connector-level `lookup` hook by running `assertResolvedAddressAllowed` against every record from `dns.lookup`. Pre-flight only — true DNS-rebind (TTL=0 swap during connect) is intentionally out of scope and tracked for follow-up
- **App icons** — Multi-resolution app icons added at `electron/resources/icons/` (16/32/48/64/128/256/512/1024 PNG) and `icon.icns` / `icon.png`. `package.json` `build` step now generates icons.
- **Pre-filled echo URLs for new request tabs** — New HTTP, gRPC, GraphQL, and WebSocket tabs open with `https://echo.restura.dev/...` already in the URL field instead of a placeholder hint. Existing persisted tabs are unaffected; this only applies to newly created tabs/connections.
- **OpenCollection v1.0.0 native support** — Restura now reads and writes the same YAML format as Bruno 3.1+ (see [docs/opencollection.md](./opencollection.md))
  - `src/lib/opencollection/` module: vendored JSON Schema, generated TS types, hand-written Zod runtime validators, YAML serializer, filesystem reader/writer (bundled and directory layouts), bidirectional bridges to Restura's internal Collection model
  - Importer: new "OpenCollection" tab in the Import dialog accepts bundled YAML files; SSE/MCP requests are surfaced via the spec's `extensions` field (`x-restura-sse`, `x-restura-mcp`); unrecognized HTTP body shapes are reported via `getAndResetUnrecognizedBodyCount()` and a `console.warn` so the user can detect data not surfaced in the editor (the original is preserved via `_oc` for export round-trip)
  - Exporter: new "OpenCollection (YAML)" entry in the collection export menu emits a bundled YAML document; the `_oc` passthrough bag keeps unmodified items byte-stable. When some items are edited but the collection root still has `_oc`, root metadata (config, docs, non-restura extensions, info extras) is preserved while only the items array and Restura-managed extensions are rebuilt
  - Vendored fixture set (simple HTTP, multi-protocol, directory layout) at `tests/fixtures/opencollection/`
  - 23 new unit/integration tests covering schemas, serializer, fs-reader, fs-writer, roundtrip, importer, exporter, and the to/from-internal bridges
  - Web-mode Playwright smoke test for the import drop-zone happy path and error path (`e2e/opencollection-import.spec.ts`)
- **Request Chaining & Workflows** — Execute requests sequentially with data passing between them
  - Create and manage workflows within collections
  - Add steps from existing requests in your collection
  - Variable extraction from responses using:
    - JSONPath (dot notation): `data.user.id`, `items[0].name`
    - Regex with capture groups: `"token":"([^"]+)"`
    - Response headers: `X-Request-Id`, `Authorization`
  - Precondition scripts for conditional step execution
  - Retry policies with configurable attempts, delay, and exponential backoff
  - Real-time execution progress and logging
  - Execution history tracking
  - Visual workflow builder with step management
  - Live extraction testing/preview
  - New "Workflows" tab in sidebar
  - Full TypeScript support with Zod validation
  - Comprehensive test coverage (43 tests)

### Changed

- `electron/main/file-operations.ts` migrated to async `fs` (no behavioral change; main process no longer blocks on disk IO)
- `electron/main/store-handler.ts` encryption key fetched from OS keychain via `safeStorage`; explicit startup warning if `safeStorage.isEncryptionAvailable() === false` so users know plaintext fallback is active
- `electron/main/main.ts` now logs uncaught exceptions for diagnosability

### Security

- Removed `com.apple.security.network.server` entitlement from `electron/resources/entitlements.mac.plist` — the desktop app is a client only
- All streaming handlers (`grpc-handler.ts`, `mcp-handler.ts`, `sse-handler.ts`, `websocket-handler.ts`, `socketio-handler.ts`) refactored to use `assertUrlHostnameSafe` before connect

### Removed

- Legacy single-bucket `ipc-rate-limiter` API surface. Every IPC handler now uses the per-handler keyed limiters (`createKeyedRateLimiter` in `electron/main/ipc/ipc-rate-limiter.ts`).

### Technical Details

- New store: `useWorkflowStore` with localStorage persistence
- New hook: `useWorkflowExecution` for React components
- New components: `WorkflowManager`, `WorkflowBuilder`, `WorkflowExecutor`, `WorkflowStep`, `VariableExtractorConfig`
- New library functions: `executeWorkflow`, `extractVariables`, `testExtraction`
- Types: `Workflow`, `WorkflowRequest`, `VariableExtraction`, `WorkflowExecution`, `WorkflowExecutionStep`
- New module: `src/lib/shared/echo-defaults.ts` — single source of truth for the hosted echo URLs (`ECHO_URLS`)

## [0.1.0] - 2025-11-17

### Added

- Initial release of Restura
- HTTP/REST request builder with all methods (GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD)
- gRPC client with reflection support
- Environment variables with `{{variable}}` syntax
- Collections for organizing requests
- Request history with favorites
- Pre-request and test scripts (QuickJS sandbox)
- Code generation (cURL, JavaScript, Python, Go, etc.)
- Import/Export support:
  - Postman collections
  - Insomnia collections
  - OpenAPI/Swagger specifications
- Authentication methods:
  - Basic Auth
  - Bearer Token
  - API Key
  - OAuth2
  - Digest Auth
  - AWS Signature
- Proxy configuration
- Cookie management
- Response viewer with syntax highlighting
- Dark/Light theme support
- Desktop app (Electron) for macOS, Windows, Linux
- Web client (Vite + React SPA on Cloudflare Pages)

---

## Version History Format

Each version entry includes:

- **Added** - New features
- **Changed** - Changes in existing functionality
- **Deprecated** - Soon-to-be removed features
- **Removed** - Removed features
- **Fixed** - Bug fixes
- **Security** - Vulnerability fixes
