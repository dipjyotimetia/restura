# ADR 0051: Updating a Collection From a Newer OpenAPI Spec

**Status:** Accepted, 2026-12-29

## Context

Importing a spec again offered **Keep both** or **Replace**. The first leaves the user with two collections, the second throws away their auth, scripts, tests and values. An API that changes every week made the import useful once.

The requests of an import are ordinary requests, so nothing told an edit of the user from a value that the import wrote.

## Decision

1. **A three-way merge, per field.** The import keeps a copy of what it made (`Collection.openapiImport`): for each operation its method, path, `operationId`, the request as generated and the id of its item. An update compares that copy, the user's request and the new import. Only the spec changed: take it. Only the user changed: keep it. Both changed: **the user's stays, and the review names the field and what the spec has.** Rows (parameters, headers, form fields, variables) merge by key and JSON bodies by field.
2. **Nothing is deleted.** A request whose operation is gone stays and is marked in the sidebar until the user deletes it or takes the mark off. A request that the user deleted does not come back, because the copy still knows its operation. A row goes only when the spec dropped it and the user never touched it.
3. **Match by method and path first, then by path without its parameter names, then by `operationId`.** Generators rename IDs, or number them (`list_1`) in an order that changes, more often than an API moves. Numbered IDs are not used, and an ambiguous key matches nothing. An operation that changes both its path and its ID looks like one dropped and one new operation; the first is kept, so nothing is lost.
4. **The copy stays in the app.** It is not in OpenCollection files, exports, share links or bucket sync, and the main process strips it on save. It repeats most of the collection, and in a shared file it would conflict on every update. It has no version of its own: a copy that does not have the expected shape counts as none.
5. **Without a copy, an update changes nothing that is sent.** This is a collection imported before this version, or opened from a file. Restura cannot tell an edit from an old value, so it adds new requests, adds missing rows switched off, and lists missing body fields. A request is found by its method and URL. The update leaves a copy, so the next one is a full merge.
6. **The review is the update.** `updateFromOpenApi` is a pure function: the review shows its result and confirming stores it. Undo restores the collection as it was, and refuses when it was edited since.
7. **A changed destination is always shown.** The review says when the spec moves its server and which requests go to another one, because their credentials go along. Extra servers (`baseUrl2`, …) keep their names from one import to the next. A spec without an absolute server never replaces a server that is known. A request that inherits its auth is not given a blank credential of its own.

## Considered options

- **Save the spec instead of the result.** Smaller for some specs and larger for others, but a new version of the importer would then make other values from the old spec, and each would look like a change by the user or by the spec.
- **Save the copy in the OpenCollection file.** Teammates would share it, at the price of decision 4.
- **Ask for each conflict.** A spec with hundreds of operations would ask too much. Keeping the edit is the answer that loses nothing.

## Consequences

- GitHub's REST spec (1,028 operations, then 1,234) updates in about 0.1 s. The copy adds about half to the stored size of a collection.
- A request that the user duplicated is their own and does not follow the spec.
- A body that would change when written again as JSON (an unquoted template, a duplicate key, `1.0`) is not merged: it is kept whole and named in the review.
- A teammate who opens the collection from Git has no copy and gets the careful update of decision 5 once.
- The MCP control server's `import_collection` still always makes a new collection.
- A contract spec attached to the collection is not updated.
- Not done: comparing a collection with a spec in CI (`restura contract-impact` compares two specs).
