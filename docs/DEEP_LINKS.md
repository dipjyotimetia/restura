# Desktop deep links

The Electron app registers the `restura://` scheme. A deep link only opens an
existing, reviewed UI action; it never sends a request or imports data without
confirmation. A collection link opens the sidebar on that collection. An
environment link shows the environment but does not make it the active one. A link
Restura cannot read says so and opens nothing.

The packages register the scheme with the system (`protocols` in
`electron-builder.json`): the Linux `.desktop` file, `Info.plist` on macOS, and
the registry on Windows. An AppImage that was not integrated into the desktop
cannot be opened by a link.

Supported routes:

- `restura://import?url=https%3A%2F%2Fexample.com%2Fcollection.json&format=postman`
- `restura://environment?id=<environment-id>`
- `restura://collection?id=<collection-id>`
- `restura://request?id=<saved-request-id>`
- `restura://settings?section=security`
- `restura://share?origin=https%3A%2F%2Frestura.dev&[a=<api-origin>&]id=<share-id>&k=<key>`

`format` is optional and may be `postman`, `insomnia`, `openapi`,
`opencollection`, `hoppscotch`, `bruno`, or `http`. Import sources must be
public URLs without embedded credentials. The link parser accepts `http:` and
`https:`, but the download itself is HTTPS-only, so an `http:` source is
refused when fetched. The user must choose **Download preview** in Restura
before any source is fetched; redirects and every target pass Restura's normal
URL, DNS, and response-size policy, and the downloaded file still goes through
the normal import review before anything is saved.

### Share links

`restura://share` opens an end-to-end-encrypted share link ([ADR 0047](adr/0047-collection-sync-and-sharing.md))
in the import dialog. It is the desktop form of the web link
`https://<app>/#/s/<id>?[a=<api>&]k=<key>`. Parameters (exactly these, each at
most once; anything else makes the link invalid):

- `origin` — the `https:` origin of the Restura app the link was created on. It
  must be a public host: no credentials, path, loopback or private address.
- `a` — optional; the API origin that stores the ciphertext, only when it
  differs from `origin` (a split app/API deployment). Also public `https:` only.
- `id` — the share id (22–64 base64url characters).
- `k` — the decryption key (43 base64url characters). It is a query parameter
  here because deep links with a fragment are refused.

The link only opens the import dialog: nothing is downloaded until the user
confirms, the ciphertext is then decrypted on this device, and the result goes
through the normal import review before anything is saved. The
key is never sent to the server. Treat a `restura://share` link like the key
itself: anyone holding it can read the shared collection until it expires or is
revoked.
