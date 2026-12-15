# Restura formal learning examples

The code-based [learning guide](../../../docs-site/src/content/docs/architecture/learning/index.md) covers all Restura protocols, AI Lab and shared features. These four finite models teach selected boundaries; they do not model-check the production TypeScript.

Download the official [TLA+ tools v1.8.0](https://github.com/tlaplus/tlaplus/releases/tag/v1.8.0) `tla2tools.jar` and use Java 21 or a compatible runtime. Keep the jar outside this repository. See [tool usage](https://github.com/tlaplus/tlaplus/blob/master/USE.md).

Starting in this directory, set `TLA2TOOLS_JAR` to the jar's absolute path, then run:

```sh
(
set -e
: "${TLA2TOOLS_JAR:?Set the absolute path to the TLC jar first}"
tmp=$(mktemp -d)
for model in HttpSend StreamSession AgentRun CollectionSync; do
  java -cp "$TLA2TOOLS_JAR" tlc2.TLC -workers 1 -metadir "$tmp/$model" \
    -config "$model.cfg" "$model.tla"
done
)
```

Expected successes at the checked bounds: HttpSend 55,986 distinct states, StreamSession 43, AgentRun 12, CollectionSync 682. For exercises, use `StreamSessionBroken.cfg` with `StreamSession.tla` or `CollectionSyncBroken.cfg` with `CollectionSync.tla`. They intentionally violate `NoStale` and `NoStaleWrite` respectively. A parser error is not a passing negative control.

Use a fresh `-metadir` when changing configurations; `-noGenerateSpecTE` avoids writing trace-exploration files into this folder during failing controls. All models model safety at finite bounds and allow terminal stuttering; no liveness or production coverage claim. Native/browser integration, auth, scripts, persistence recovery, real provider execution, transport fidelity and runtime performance need separate tests.
