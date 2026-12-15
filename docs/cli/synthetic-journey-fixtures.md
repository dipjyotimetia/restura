# Synthetic journey fixtures

Run `restura regression verify cli/src/commands/__tests__/fixtures/regression/journey.json` from a repository checkout with the CLI available.

A `schemaVersion: 1`, `kind: journey` case uses the offline evidence contract. The observation carries a selected synthetic ID and one window per source (HTTP, Kafka, SSE). The fixed v1 assertion is exactly one matching observation in each complete window. Offsets sort within a source; they are not a cross-source clock or causal link.

| Outcome | CLI exit |
| --- | --- |
| One matching observation per complete source | 0 |
| Missing, wrong-ID, or duplicate matching observation in a complete source | 1 |
| Incomplete window, unresolved correlation, invalid input or digest mismatch | 2 |

The JSON report omits observations and their correlation IDs. Observation hashes cover the canonical, fixed-source and offset-sorted observation; the assertion hash identifies the fixed v1 rule separately. Do not edit a saved observation without creating a new case revision and digest. No live network or Desktop timeline store is used; this is a synthetic CLI playback fixture, not evidence of a live system.
