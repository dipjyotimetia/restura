# Restura formal learning examples

The code-based [learning guide](../../../docs-site/src/content/docs/architecture/learning/index.md) covers all Restura protocols, AI Lab and shared features. These four finite [Quint](https://github.com/quint-co/quint) models teach selected boundaries; they do not model-check the production TypeScript.

| File | Safe instance | Negative control |
| --- | --- | --- |
| `HttpSend.qnt` | `HttpSendSafe` | none |
| `StreamSession.qnt` | `StreamSessionSafe` | `StreamSessionBroken` (violates `NoStale`) |
| `AgentRun.qnt` | `AgentRunSafe` | none |
| `CollectionSync.qnt` | `CollectionSyncSafe` | `CollectionSyncBroken` (violates `NoStaleWrite`) |

Each file holds one parameterised module, plus instance modules that fix its constants (the old TLC `.cfg` files) and carry `quint test` scenarios.

## Run every check

You need Node.js and Java 17 or later. From the repository root:

```sh
npm ci --prefix .github/tools/quint --ignore-scripts
npm run models:check
```

`scripts/check-quint-models.mjs` typechecks each model, runs its tests, and model-checks every invariant exhaustively with `quint verify --backend tlc`, which compiles the spec to TLA+ through Apalache and runs TLC on it. It downloads the pinned Apalache release and checks its SHA-256 first. The safe instances must hold and reach exactly these distinct state counts, the same as the original TLA+ models: HttpSend 55,986, StreamSession 43, AgentRun 12, CollectionSync 682. Both negative controls must end in a counterexample for their named invariant while `TypeOK` still holds; a parse or type error fails the check. CI runs the same script (`.github/workflows/formal-models.yml`).

## Run one model by hand

Run `npm run models:check` once first: it installs Apalache where Quint looks for it. The pinned CLI overrides `tar` to a patched 8.x release, which Quint's own downloader can't use, so pass `--backend typescript` to `quint test` and `quint run` (the default Rust backend would try to download its evaluator). With the pinned CLI on PATH (`export PATH="$PWD/.github/tools/quint/node_modules/.bin:$PATH"`), from this directory:

```sh
quint typecheck StreamSession.qnt
quint test StreamSession.qnt --main StreamSessionSafe --backend typescript
quint verify StreamSession.qnt --main StreamSessionSafe --backend tlc \
  --invariants TypeOK NoStale CurrentVisible
quint verify StreamSession.qnt --main StreamSessionBroken --backend tlc --invariant NoStale
quint run StreamSession.qnt --main StreamSessionBroken --invariant NoStale --max-steps 10 --backend typescript
```

The last two are supposed to fail with a counterexample. `quint run` is a random simulator: quick for exploring, but only `quint verify` covers every reachable state. `quint verify` writes `_apalache-out/` into the working directory (ignored by git). Each `quint verify` starts an Apalache server on port 8822 unless you pass `--server-endpoint`, so don't run two by hand at once; the script gives each call its own port.

All models check safety at finite bounds and allow terminal states (TLC's deadlock check is off); no liveness or production coverage claim. Native/browser integration, auth, scripts, persistence recovery, real provider execution, transport fidelity and runtime performance need separate tests.
