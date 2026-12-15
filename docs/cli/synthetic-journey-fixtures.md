# Synthetic journey fixtures

A journey case checks that one synthetic HTTP action, its Kafka event and its SSE notification
were all observed with the same correlation value. It is offline fixture evidence: the
verifier opens no broker, SSE or HTTP connection and does not read the Desktop stream timeline.
This is the first increment of #1478; capturing a journey in Desktop and playing it back there
are later work.

```sh
restura regression verify cli/src/commands/__tests__/fixtures/regression/journey.json
```

## Case format

The envelope is the same as an HTTP regression case (`schemaVersion: 1`, `caseId`, `revision`,
`observation`, `observationDigest`, ordered `assertions`, the same identifier rules and the same
JSON number and duplicate-key rules), with `kind: "journey"`.

- `observation.correlation` is the selected synthetic value. It must look like `demo-…`, so a
  real request, order or customer ID cannot be saved.
- `observation.sources` lists up to 8 sources. Each has a safe `id`, a `kind` (`http`, `kafka`
  or `sse`), the `selector` the correlation was taken from, whether the capture window was
  `complete`, and its `observations`.
- A selector is an HTTP header name for `http` (`{"kind":"header","name":"x-correlation-id"}`)
  and a dotted JSON path of plain property names for `kafka` and `sse`
  (`{"kind":"json","path":"$.meta.correlationId"}`).
- An incomplete window must say why in `gap`: `truncated`, `reconnected`, `dropped` or
  `timeout`. A complete window has no `gap`.
- Each observation has a per-source `offset` and the selected `correlation`, or `null` when the
  selector matched nothing. Offsets are unique within a source and set the order there. They are
  not a clock across sources, and timestamp adjacency is never used to join events.
- Each assertion names a `sourceId` and a `count`: `at-least-one` or `exactly-one`.

Nothing else from a message is stored: no payload, header value, broker address or credential.

## Verdicts

| Assertion | Pass | Assertion failed | Not verified |
| --- | --- | --- | --- |
| `at-least-one` | a matching observation, in any window | none in a complete window with every correlation resolved | none, and the window has a gap or an unresolved correlation |
| `exactly-one` | one match in a complete window with every correlation resolved | two or more matches in any window, or none in a complete, resolved window | one or no match, and the window has a gap or an unresolved correlation |

The case passes (exit `0`) when every assertion passes. Any failed assertion makes the case
fail (exit `1`), even if another assertion could not be verified. Otherwise an assertion that
could not be verified makes the case not verified (exit `2`, reason `journey-not-verified`).
Invalid input and a digest mismatch are also not verified. The report lists each assertion with
its source ID, count, verdict and reason, plus the observation and assertion digests. It never
includes correlation values, selectors or observations.

`observationDigest` is lowercase SHA-256 hex of the observation as compact JSON with keys in the
order `correlation`, `sources`; for each source `id`, `kind`, `selector` (`kind` then `name` or
`path`), `complete`, `gap` (`null` when complete) and `observations` sorted by offset, each as
`offset`, `correlation`. Reordering observations in the file changes neither the digest nor the
verdict. `assertionDigest` covers `[{"sourceId":…,"count":…},…]` in assertion order. Do not edit
a saved observation; save a new revision with a new digest.

## Guided samples

| Sample | What it shows | Verdict | Exit |
| --- | --- | --- | --- |
| [journey.json](../../cli/src/commands/__tests__/fixtures/regression/journey.json) | one match in each source | pass | 0 |
| [journey-wrong-correlation.json](../../cli/src/commands/__tests__/fixtures/regression/journey-wrong-correlation.json) | the Kafka event carries another correlation value | assertion failed (`missing`) | 1 |
| [journey-duplicate.json](../../cli/src/commands/__tests__/fixtures/regression/journey-duplicate.json) | the Kafka event appears twice | assertion failed (`duplicate`) | 1 |
| [journey-missing.json](../../cli/src/commands/__tests__/fixtures/regression/journey-missing.json) | no SSE notification in a complete capture | assertion failed (`missing`) | 1 |
| [journey-capture-gap.json](../../cli/src/commands/__tests__/fixtures/regression/journey-capture-gap.json) | the SSE capture reconnected and saw nothing | not verified (`reconnected`) | 2 |

The samples are synthetic and safe to keep in the repository. Keep your own cases in a directory
outside the OpenCollection tree, delete them like any other test fixture, and do not copy real
payloads, header values or broker addresses into them.
