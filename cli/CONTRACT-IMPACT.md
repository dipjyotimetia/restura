# OpenAPI contract impact

Materialize the base and head specs from the intended Git objects into files under
the working directory; the CLI records the full SHAs you supply, it does not
read Git or independently attest those file/revision bindings. Supply a JSON
object of exact operation IDs to case ID arrays, for example
`{"readOrders":["order-status-v1"]}`.

```sh
restura contract-impact --before base.yaml --after head.yaml --map cases.json \
  --base "$BASE_SHA" --head "$HEAD_SHA" --format markdown
```

Use JSON (the default) for automation. The advisory compares OpenAPI 3.0 and
3.1 operation parameters, request bodies, and declared responses structurally,
not semantically. Nested schema annotation changes may be reported as changes rather than silently discarded. It reads bounded local files only; remote references, moved
or ambiguous operations and unsupported shapes (including security/server
overrides) are not verified. A mapped case is **not run**; no network or test
execution occurs. Exit 0 means the supported analysis completed, not that the
API is compatible or tests passed. Exit 2 means some analysis was not verified.
