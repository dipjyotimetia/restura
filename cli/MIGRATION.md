# Migration preflight

Run `restura migration inspect ./postman-export.json` from the input root to
inspect a local Postman export before running any requests. The same command
accepts Postman v2.0 / v2.1 JSON, v3 JSON or YAML documents, v3 folders and v3
zip archives, and reports which version it read (`sourceVersion`). It will not
resolve remote inputs or execute scripts. Output is JSON by default; use
`--format markdown` for a reviewable report.

Each request or unsupported item appears once. Runtime skips and the
importer's reason codes (`diagnostics`) sit on the item they belong to. An item
is identified by its declared Postman ID when a single JSON document declares a
unique one, otherwise by its pointer into the ordered source tree (`item:/0/2`,
counted after the importer drops entries that are not items). Names are never
used as identity: a diagnostic whose item name several items share is listed
under `unattributedDiagnostics` with every candidate, and each candidate is
`unknown`. These are item IDs, not assertion IDs.

Static candidates are not verified. The command does not compare an incumbent
runner or certify assertion coverage, and reporting without `--strict` does
not assert migration success.

## Exclusions

A pilot owner can exclude items with `--exclusions exclusions.json`, a relative
file in this shape:

```json
{
  "exclusions": [
    { "id": "item:/3", "explanation": "Kafka consumer, covered elsewhere", "approver": "pilot-owner" }
  ]
}
```

An excluded item stays in the report and in `totals.declared`, with its
explanation and approver in both JSON and Markdown. It no longer blocks, but
it is never verified either: when every item is excluded the report says
`no-eligible-items`. An ID the report does not list is an input error.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | A report was written (without `--strict`). |
| `1` | `--strict`: an item that is not excluded is blocked. |
| `2` | `--strict`: nothing blocks but nothing is verified (always, in this release), including an empty collection or no eligible items. Also a bad flag or an internal error. |
| `3` | The input could not be inspected: a refused path or symlink, a missing, unreadable, corrupt, oversized or non-Postman input, or an invalid exclusions file. A typed report with a fixed `error.code` and no input content goes to stdout, with or without `--strict`. |

Use a trusted, static local checkout, not a folder another process can rewrite
while it is inspected. A possible unsupported bridge in script text remains
unknown until tested; it is not a definite runtime blocker.
