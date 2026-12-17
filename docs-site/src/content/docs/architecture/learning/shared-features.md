---
title: Collections, workflows and shared features
description: Trace collection identity, portability, workflows, tests, sync, and recovery.
---

**Source baseline:** [main at 278b480](https://github.com/dipjyotimetia/restura/tree/278b480b421ff06d586c42433f4b1a759f29619d). This chapter describes the checked-in architecture and names test entry points. It is neither a current release manifest nor evidence that those tests were run for this chapter. Draft proposals or PRs are not treated as available features.

## Navigation

- [How to think about collections](#how-to-think-about-collections)
- [How a request becomes a verdict](#how-a-request-becomes-a-verdict)
- [Import and export are translations](#import-and-export-are-translations)
- [Designing, mocking and measuring APIs](#designing-mocking-and-measuring-apis)
- [Choose a persistence and sharing model](#choose-a-persistence-and-sharing-model)
- [Chrome and VS Code](#chrome-and-vs-code)
- [Three practical labs](#three-practical-labs)
- [Where to read and test next](#where-to-read-and-test-next)

## How to think about collections

**Workspace** is the working context, not a synonym for a **Collection**. A Collection groups saved Requests, connection setup and authored Workflows. A Request represents a one-shot protocol operation; a Session is a connection whose current messages are not equivalent to saved collection content. Kafka/MQTT presets can reopen a connection form without reproducing a broker conversation. WebSocket is an explicit CLI exception; several other presets are skipped rather than executed. Use the [generated capability matrix](https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/docs/CAPABILITY_MATRIX.md) instead of inferring run support from a saved item’s existence.

| Thing | Useful identity | What it does not establish |
| --- | --- | --- |
| Collection and nested item | Internal IDs where persisted; repository-relative files and source-format identity when external | A display name is not unique; matching a filename does not prove a migration round trip preserved an item. |
| Environment | Named active variable context, optionally extending another | Selecting a name is not authorising a send; production-looking labels are not a policy boundary. |
| Request | Method/protocol, configuration, plus identity in its Collection | Same path is not same payload or effective auth. |
| Session | Saved connection setup versus live connection and messages | Reopening configuration is not replaying the connection, events or broker state. |
| Run outcome | Scope, runner, evaluated results and recorded skips | An imported item, matching ID, or generated report is not proof that its assertion ran. |

Start with `src/store/useCollectionStore.ts` → `shared/collections/tree-edit.ts` for add, edit and move; `src/store/useEnvironmentStore.ts` for Environment state. The tree-edit seam matters because keyed edits must preserve identity and format sidecar metadata, and an unchanged operation should not rewrite the collection. See `shared/collections/tree-edit.test.ts` and `src/store/__tests__/collectionTreeEdit.characterization.test.ts`.

### Variables, auth and scripts are independent inputs

An Environment selects variable values. A Collection or folder can supply variables, inherited scripts and inherited authentication. The command runner can also load environment and data inputs. Actual precedence is runtime- and namespace-sensitive: on the CLI, enabled values from ancestor folders are layered outer to inner, over environment and Collection values, beneath an iteration row. Postman globals have their own lowest-precedence import input. Do not equate `pm.environment`, `pm.collectionVariables`, `pm.variables` and runtime secret resolution.

Plain non-secret values can be interpolated. A secret handle points to protected storage rather than carrying plaintext. Desktop main resolves supported handles at the sending boundary; the CLI can consume configured workload inputs and supported external secret providers, but does not borrow a Desktop OS keychain. Missing required secret values or unsupported inherited auth must be handled as refusals, not silently replaced by anonymous sends. An explicit Postman “No Auth” beneath configured ancestor auth is particularly important: Restura’s internal “none” can mean inherit, so the importer/runner tracks the mismatch rather than accidentally sending with credentials.

The script sandbox runs QuickJS with bounded capabilities. It offers Restura’s `rs.*` and supported Postman `pm.*` compatibility, not a complete Postman or Node runtime. Import may normalise namespace spelling. Browser/desktop and CLI do not expose all the same bridges: CLI does not wire `pm.sendRequest`, `pm.cookies` or `pm.vault`. Test dynamic control flow and cookie behaviour on the **runner you will use**, as well as in the editor. Start with `shared/auth/inheritance.ts`, `shared/scripts/script-executor.ts`, `cli/src/runner/collectionLoader.ts`, and `docs/postman-compat.md`.

## How a request becomes a verdict

```mermaid
flowchart TD
  A[User selects a collection and scope] --> B[Loader normalises tree and format]
  B --> C[Flatten runnable items with inherited settings]
  B --> D[Record import diagnostics and unsupported items]
  C --> E[Apply variables and bounded scripts]
  E --> F{Can this runtime safely execute?}
  F -->|No| G[Refusal or skip with reason]
  F -->|Yes| H[Transport adapter and shared protocol core]
  H --> I[Assertions and optional contract checks]
  D --> J[Result and report]
  G --> J
  I --> J
```

**Collection run** sequences planned requests in scope. The shared folder `shared/collection-run/` models flattening, scope, sequencing, evidence and verdict; app and CLI adapters still differ. The CLI loader materialises effective auth/scripts and exposes requests plus skip records. Individual executors in `cli/src/runner/executors/` handle protocol differences; shared protocol code shapes sends and applies transport safeguards. Use `cli/src/runner/runner.ts` for lifecycle, not as a generic import preview.

**Workflow** is a separate authoring and execution model, with typed bindings and selected bounded controls. Desktop authoring/execution is wired through `src/features/workflows/hooks/useOwsWorkflowExecution.ts`; CLI registration and harness begin at `cli/src/commands/workflow.ts`. A workflow does more than “run every request”, and it is not evidence of arbitrary graph-node transport support, deployment orchestration, or durable resume. Read the existing examples and runtime-caps documentation before migrating a flow that makes branching decisions on a response.

**CLI reports** are an observable contract. Use `cli/src/commands/run.ts`, `cli/src/reporters/types.ts`, and its JSON/JUnit exporters. A scoped run can emit supported outputs without involving Desktop. Scope, tests actually evaluated, skipped items, transport errors and import warnings are different evidence. For example, `--strict-import` stops for reported import loss but does not cover every platform skip; `--fail-on-skip` addresses the runner’s skip policy. A PDF, rendered HTML, or empty JUnit report is not a green verification gate by itself. Check the result and exit status together. The current CLI supports reported failure/skip options and test assertions; do not assume the proposed shared execution-event ADR has replaced this schema.

### Failure interpretation guide

| What you see | Check next |
| --- | --- |
| Collection imports correctly; zero requests sent | Confirm folder scope and runtime support. Check missing credentials and skip records separately from parse warnings. |
| Desktop sends but CI does not | Compare effective auth, scripts/bridges, protocol transport, proxy/TLS and secrets; never solve by turning off verification. |
| HTTP returns 200 but run fails | Read assertion and contract outcomes; transport success alone is not product success. |
| Run starts with a different inherited token | Audit namespace precedence, explicit no-auth, private inputs and per-folder inherited settings. Do not log the token to diagnose identity. |
| Two workflows disagree | Recreate the same bindings, input order, runtime and actual target; visual similarity is not equivalent execution. |

## Import and export are translations

OpenCollection is a portable file format, not a byte-for-byte copy of IndexedDB or a reliable envelope for every vendor extension. Postman v2/v3, supported Insomnia/Bruno/Hoppscotch formats, OpenAPI, HAR, cURL and .http enter through adapters; check available export formats separately rather than assuming symmetry. Postman loading supports v2/v3 via shared parsers, and v3 may arrive as a folder, archive or supported bundled file. Conversion returns diagnostics and may retain compatibility sidecar information. An unchanged import/export can still move or drop semantics where formats disagree.

**Migration procedure:** preserve the original; import a copy; review unsupported/approximated entries; check secret variables and auth inheritance; run a synthetic no-secret corpus on the actual target runtime; inspect assertion results then export and re-import a small fixture. On Desktop, an imported secret may be represented differently than in a browser or a headless normalized project. Never assume previous runtime history, workspace memberships, monitor jobs, plugins, or external secrets are carried across by a collection file.

Sources: `shared/collections/postman/`, `shared/opencollection/`, `src/components/shared/ImportDialog.tsx`, `cli/src/runner/postmanImport.ts`; tests: `shared/collections/postman/complex-fixtures.test.ts`, `cli/src/runner/__tests__/postmanLoad.test.ts`, `src/components/shared/__tests__/ImportDialog.postman-v3.test.tsx`.

## Designing, mocking and measuring APIs

| Tool | The question it answers | What it cannot prove |
| --- | --- | --- |
| Attached OpenAPI contract check | Does a particular observed HTTP exchange match a located operation and the supported response checks? | Whole-spec compatibility, actual consumer impact, or provider/broker verification. Source loaders differ by runtime; check the matrix for file, inline and URL behavior. |
| Local Desktop mock | Can a developer exercise a route/configured response without a real dependency? | That a staging deployment responded correctly or that fixture fidelity matches the dependency. |
| Collection/Workflow execution | Do the selected operations and assertions succeed under this runtime and environment? | Capacity at scale, coverage of skipped or unconfigured operations. |
| Load tool | What behavior do configured traffic and the observed runtime produce? | SLO compliance independently of runner saturation, protocol limits or rate controls; unlike a distributed load engine, the UI is not a fleet scheduler. |

Contract chain: `shared/contracts/spec.ts` reads bounded supported spec forms, `operationMatcher.ts` locates a method/path instead of indiscriminately using a schema, and `check.ts`/validator evaluate the exchange. Renderer source loading is in `src/features/contracts/lib/specLoader.ts`; CLI orchestration is in `cli/src/runner/contract.ts`. Desktop mocks begin in `electron/main/handlers/mock-server-handler.ts`; `src/store/useLoadTestStore.ts` and `src/features/load-testing/` are the load entry points. Benchmark a loopback test and watch driver saturation before attributing all latency to the service. Use the documented browser/Desktop limits and do not direct load at unapproved systems.

## Choose a persistence and sharing model

| Model | Best fit | Boundary or failure mode |
| --- | --- | --- |
| Browser local | Personal exploration without desktop install | Data is local to browser storage, not a shared workspace or an encrypted backup. Profile/site-data reset can remove it. |
| Desktop local | Native protocols, supported keychain handles | Secrets stay close to the sending boundary; verify backup/restore separately from ordinary app storage. |
| OpenCollection files + Desktop Git | Repo-reviewed definitions and CI on clean checkouts | File content is the durable project form. Git Sync works on the managed collection paths; it is not a general repo deployer. Commit validation, conflict review and credential handling remain important. |
| Synced folder | Coordinate via company-approved folder tooling | Provider behavior and conflict copies vary. Compare against the last known base. Do not assume a filename containing “conflicted copy” is safe to overwrite. |
| Customer S3-compatible bucket | Optional app-managed collection sync with customer storage | Manifest compare-and-swap, immutable content-addressed blobs, conflict reconciliation and optional encryption do not automatically give backup/restore. CLI support is a read path, not a full pull/push UI. |
| Encrypted sharing | Deliberate sharing to someone who should read a collection | Link/key handling is access control. It does not establish a shared editable collection, revision history or reversible access after disclosure. |

```mermaid
flowchart TD
  A[Local collection or explicit share] --> B[Prepare and redact portable copy]
  B --> C{Target selected}
  C -->|Git or folder| D[Write managed files and detect competing edits]
  C -->|Bucket| E[Upload immutable blobs]
  E --> F[Publish manifest with compare-and-swap]
  F -->|Concurrent change| G[Pull and review merge or refuse]
  C -->|Share| H[Share encrypted portable copy]
  D --> G
  G --> I[Resolve conflict then verify result]
  F -->|Success| J[Synced revision - not restore proof]
```

**Important details.** The ADR 0047 v1 sync scope is the collection and permitted redacted collection variables, not whole Environment configurations or plaintext secrets. Redaction knows storage slots and suspicious field names, not every custom header, parameter, body or script. Review the actual projected output first. Secret handles are not transferable credentials. Bucket reconciliation must not copy a retained local secret into a moved, renamed or altered remote item without resolution. When an encryption passphrase/share key is lost there is no Restura recovery route for protected content. A synced deletion can become the current revision across clients. For enterprise recovery, maintain a separately protected, verifiable pre-deletion copy and rehearse recovery. Do not assume an S3-compatible provider supports object versioning or a recovery point just because it accepts the API.

Sources: `docs/adr/0047-collection-sync-and-sharing.md`, `shared/sync/prepare-collection.ts`, `shared/sync/engine-reconcile.ts`, `shared/sync/engine-layout.ts`, `electron/main/handlers/git-sync-handler.ts`, `src/features/sync/s3SyncService.ts`, `cli/src/runner/s3CollectionSource.ts`. Tests: `shared/sync/conflict-copies.test.ts`, `shared/sync/prepare-collection.environments.test.ts`, `e2e-electron/specs/git-merge.spec.ts`.

## Chrome and VS Code

**Chrome capture** is an opt-in source of a portable trace, not a universal traffic collector. Its browser extension has a session store and export action, and can bridge to Desktop where configured. Inspect its captured data for credentials and customer content before export or sharing; design labs with synthetic endpoints. Entry points: `extension/chrome/src/background/session-store.ts`, `extension/chrome/src/lib/export-actions.ts` and `extension/chrome/src/lib/bridge-client.ts` inside the extension; receiving boundary `electron/main/handlers/capture-bridge-handler.ts`. The capture is historical browser observation, not a regression replay or staged validation.

**VS Code** offers OpenCollection language validation and request utilities; workspace tests use the CLI resolver/invocation where supported, while request CodeLens has distinct send/inspect wiring. Test Explorer output and promoted collection reports depend on the chosen repo and CLI installation, not Desktop’s current tab, keychain or proxy settings. Sources: `extension/vscode/src/extension.ts`, `extension/vscode/src/offering1_lang/validate.ts`, `extension/vscode/src/workspace/cliInvocation.ts`, `extension/vscode/src/offering3_codelens/sendInspect.ts` within the extension.

## Three practical labs

1. **Same definition, different runtime.** Use a synthetic HTTP endpoint, one collection, a folder variable and an iteration input. Run Desktop, then use the CLI on a clean checkout. Save JUnit/JSON and compare the assertion count and selected path. Add a known unsupported preset and observe whether both skip it. Explain the difference without printing credentials.
2. **Portability with a refusal.** Use the curated v3 fixture or a no-secret clone. Find an import diagnostic and a platform skip. Run strict import and explicit fail-on-skip against safe local endpoints only. Record which exit derives from an import warning and which derives from runtime scope. Export and re-import; identify any intended/uncertain differences before presenting parity.
3. **Recovery instead of blind sync.** In a disposable repository or test bucket, save a verified redacted copy of a synthetic collection. Rename or delete one harmless request on one client. Explain the merge/conflict result and deliberately restore to an isolated checkout/profile using the saved copy. Success means the intended request identity and portable content actually return; credentials must be re-provisioned separately.

## Where to read and test next

| Question | Follow the code |
| --- | --- |
| How are identity and wrappers preserved? | `shared/collections/tree-edit.ts`, `shared/opencollection/`, `src/store/useCollectionStore.ts` |
| How do environment and inheritance change the run? | `shared/auth/inheritance.ts`, `shared/collection-run/flatten.ts`, `cli/src/runner/__tests__/scriptRunnerVars.test.ts` |
| Which checks really ran? | `shared/collection-run/evidence.ts`, `verdict.ts`, `cli/src/reporters/types.ts`, `cli/src/runner/__tests__/runScope.test.ts` |
| Why does a malformed response fail? | `shared/contracts/check.test.ts`, `cli/src/runner/__tests__/contract.test.ts` |
| Why did Git or bucket state differ? | `shared/sync/engine-reconcile.ts`, `cli/src/runner/__tests__/s3CollectionSource.test.ts`, `e2e-electron/specs/git-merge.spec.ts` |

The key operational habit: write down **runtime, collection revision, scope, active identity, evaluated assertions, and observed output** before drawing a conclusion. A UI badge, exported artifact or synchronised file by itself cannot answer all six.
