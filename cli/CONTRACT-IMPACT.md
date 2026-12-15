# OpenAPI contract impact

Materialize the base and head specs from the intended Git objects into files under
the working directory; the CLI records the full SHAs you supply, it does not
read Git or independently attest those file/revision bindings. Supply a JSON
object from operation keys to case ID arrays. A key is an exact `operationId`
or a method and path, for example
`{"readOrders":["order-status-v1"],"GET /users/{id}":["user-read-v1"]}`.

```sh
restura contract-impact --before base.yaml --after head.yaml --map cases.json \
  --base "$BASE_SHA" --head "$HEAD_SHA" --format markdown
```

Use JSON (the default) for automation. The report carries `schemaVersion`, the
`analyzer` name and version, the SHAs, a `summary` of counts, the findings and
any `staleMappings`.

The advisory compares OpenAPI 3.0 and 3.1 operation parameters, request bodies,
declared responses, effective security (with the schemes it names) and
effective servers structurally, not semantically. Operations are matched by
method and path with template names normalised, so `/users/{id}` and
`/users/{userId}` are the same operation. Root `servers` and `security` count
only where they differ and the operation (or, for servers, its Path Item) does
not override them; changed `webhooks` are reported as not verified.

Each changed operation lists JSON pointers to what changed, inside the
operation as compared (local references inlined, parameters keyed `in:name`).
Edits to `description`, `summary`, `example`, `examples` and `externalDocs` are
`docs-only` and are not counted as impacting. An `operationId` rename on the
same route and an added optional non-path parameter are `non-breaking`; every
other change is `potentially-breaking`. This is not a compatibility verdict.

A method and path key is the fallback for an operation whose `operationId` is
missing or not in the map. An operation matched by both kinds of key is
`ambiguous`; one matched by neither is `unmapped`. Duplicate map keys (including two paths that normalise to the same
key) are refused. Keys that match no head operation are listed as stale. The
CLI reads bounded local files only; remote references, moved or duplicated
operation IDs and unsupported shapes (such as callbacks) are not verified. A
mapped case is **not run**; no network or test execution occurs.

Exit codes: `0` means the supported analysis completed and every impacting
change is mapped, not that the API is compatible or tests passed. `1` means a
coverage gap: an impacting change is unmapped or ambiguously mapped, or a map
key is stale. `2` means some analysis was not verified, or the input could not
be read.
