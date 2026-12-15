# Migration preflight

Run `restura migration inspect ./postman-export.json` from the input root to
inspect a local Postman export before running any requests. The same command
accepts local v3 folders and zip archives. It will not resolve remote inputs
or execute scripts. Output is JSON by default; use `--format markdown` for a
reviewable report.

The report separates runtime skips from import diagnostics. Static candidates
are not verified; position IDs refer to normalised loader output, not stable
Postman item or assertion IDs. The command does not compare an incumbent
runner or certify assertion coverage. With `--strict`, a known blocker exits
1 and unverified or invalid input exits 2. Reporting without `--strict`
does not assert migration success.

Use a trusted, static local checkout, not a folder another process can rewrite
while it is inspected. A possible unsupported bridge in script text remains
unknown until tested; it is not a definite runtime blocker.
