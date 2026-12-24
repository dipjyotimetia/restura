# ADR 0054: Response Size Limit and Send and Download

**Status:** Accepted, 2026-12-24

## Context

Every HTTP response was read into memory and refused above 10 MB, on every platform. The number came from the Cloudflare Worker, whose isolate has 128 MB. On the desktop it meant that a 12 MB export could not be looked at, and because **Download** saves the body the app already holds, it could not be saved either. The error suggested leaving the app and using curl.

## Decision

1. **The limit is an option of the shared core.** `executeHttpProxy` takes `maxResponseBytes` and passes it on in the `FetcherRequest`, so a fetcher that decodes bodies itself (desktop, CLI) stops an inflating layer at the same number. It counts decompressed bytes and is checked while reading. Without the option it is still 10 MB.
2. **Desktop: a setting, 50 MB by default, 1 to 200 MB.** The IPC schema enforces the range in the main process again. 200 MB is where a body, its base64 form and the copies on the way to the window still fit comfortably in one process and well inside V8's string limit. There is no override per request: one number is easier to find again, and a request that needs more has the download.
3. **CLI: `restura run --max-response-size`**, same default and range. Self-host: `MAX_RESPONSE_MB`, 10 MB by default. The hosted Worker stays at 10 MB. Its streaming route is not used to get around that: the browser would then hold the body, with no better way to save it.
4. **"Send and download" streams to a file, without a limit.** The shared core offers a body to a `bodySink` before buffering it. Everything before that point is the ordinary send, so auth, redirects, cookies, proxy, TLS and decompression cannot drift apart. The request timeout covers the wait for the answer, not the transfer.
5. **The file belongs to the main process.** It shows the save dialog, checks the folder and writes; the window gets the path only to display it. The dialog opens when the headers are in, so that it can suggest the server's own file name. The body waits meanwhile. A folder outside the home directory is allowed, as for collection folders picked in a dialog; system, credential, git and startup-code locations are not, and picking one opens the dialog again, because the request has already been sent. The bytes go to `restura-download-….part` beside the target and are renamed at the end.
6. **Only a 2xx answer is saved.** Any other status is shown like a normal response, with a notice that nothing was saved.
7. **Large bodies stay out of everything else.** The panel shows the first 2 MB of a text body over 10 MB (256 KB of a single endless line) until asked for all of it. The console cuts a body before it masks secrets, history keeps 64 KB, contract checks skip bodies over 10 MB, and the script sandbox copies a body in only when a script reads it and refuses one over 48 MB by name.

## Consequences

- An open tab keeps its last response in memory, so many tabs with large responses add up.
- Test scripts and response variables do not run for a download, because they need the body. The panel says so.
- A server may give up while the save dialog is open. The download then fails and says that the response broke off.
- Without a size limit, a compressed response can fill the disk. The user chose to save it, sees it grow and can cancel; a full disk removes the partial file.
- gRPC, SSE error bodies, AI providers, contract specs, OAuth tokens and `pm.sendRequest` keep their 10 MB.
