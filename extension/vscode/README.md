# Restura for VS Code

Bring [Restura](https://restura.dev) API collections into your editor. Restura collections are git-native [OpenCollection](https://opencollection.com) YAML files that live in your repo — this extension makes them first-class, lint-able, runnable citizens of the codebase.

This is **not** the full Restura app in a panel. It deliberately does only what an editor can do better than a separate GUI: structured editing, a native Test Explorer, and inline send — all over the same files your team already commits.

## Features

### 1. OpenCollection language support

- **Schema validation** of request files (`http` / `grpc` / `graphql` / `websocket`) against the OpenCollection element schemas — squiggles on missing/invalid fields, located to the offending line.
- **Autocomplete + hover** on root `opencollection.{yml,yaml}` files via the bundled JSON Schema (requires the [YAML extension](https://marketplace.visualstudio.com/items?itemName=redhat.vscode-yaml); validation of request files works without it).

### 2. Test Explorer

Your collections appear in VS Code's native **Testing** view, mirroring the folder structure. Run the whole collection, a folder, or a single request — pass/fail, durations, and assertion details show inline. Runs shell out to the `restura` CLI, so local results match CI exactly.

### 3. Inline Send / Run test

CodeLens actions above each request:

- **▶ Send** (HTTP/GraphQL) — sends the request through Restura's shared protocol core (SSRF guard, header policy, redirect handling, wire-level auth) and shows the response in a side panel. Auth is inherited from the folder or collection like in the app. Variables resolve from the `restura.env` file, the collection's environment and the folders above the request; Send names any that have no value. Pick an environment of the collection above the request: Send and test runs use it, and the collection's own variables (the first environment, when it is called `default`) still apply on top. A running Send can be cancelled. It does not run scripts.
- **▶ Run test** — runs just that request through the CLI and reports assertions.

### 4. `.http` files

`.http` and `.rest` files of the REST Client, JetBrains IDEs and Visual Studio work without an import. What is supported, and what is not sent, is in the [CLI reference](https://github.com/dipjyotimetia/restura/blob/main/cli/README.md#http-files).

- **▶ Send** sends the text in the editor, saved or not. A request that uses the response of an earlier one, such as `{{login.response.body.$.token}}`, asks you to send that one first; responses are kept in memory until the file is closed. A request with a pre-request script is only run by **Run test**.
- **▶ Run test** saves the file and runs that request through the CLI, with the ones it reads from.
- A request marked `# @note` asks before it is sent, also in the Test Explorer and when another one needs it.
- **Environments** come from `http-client.env.json` in the folder of the file or the nearest one above it. Choose one on the first line of the file. None is used until you do. The file must be inside the workspace, links followed. `restura.env` takes its place when set, and you are asked before a `${NAME}` in it is read from your machine. If the workspace settings choose it, it must be inside the workspace.
- **Test Explorer** shows each file with its requests. The **Problems** panel lists what is not sent (warning) or left out (information) in files you have open. Problems with files that a body names show when you send.
- Before a file reads a name from your environment or `.env` for the first time, you are asked. Once allowed, you are not asked again for that file and name.
- With the REST Client enabled, Restura hides its own **Send** so that there is only one. Change that with `restura.httpFiles`.

## Requirements

- The [`restura` CLI](https://www.npmjs.com/package/restura-cli) on `PATH` or in your workspace `node_modules` (used by the Test Explorer and **Run test**). Override the path with `restura.cliPath`. For `.http` files it must know `--line`; an older one is named in the message.
- Node.js 24+.
- Trusted, local workspaces only (no virtual/untrusted workspaces — the extension runs a CLI and makes network requests).

## Settings

| Setting                   | Default | Description                                                            |
| ------------------------- | ------- | ---------------------------------------------------------------------- |
| `restura.cliPath`         | `""`    | Path to the `restura` binary (auto-resolved if empty).                 |
| `restura.allowLocalhost`  | `true`  | Allow Send/test runs to target localhost.                              |
| `restura.allowPrivateIPs` | `false` | Allow private/RFC-1918 targets. Cloud-metadata endpoints stay blocked. |
| `restura.env`             | `""`    | Env file (JSON/YAML), relative to the workspace folder. For Send and test runs. |
| `restura.httpFiles` | `auto` | What to add to `.http` files: `auto` hides **Send** while the REST Client is enabled, `on` always shows it, `off` leaves the files alone. |

## Development

This is the `restura-vscode` npm workspace. It bundles with esbuild to `out/extension.js` and imports Restura's shared protocol core from the repo, so build it from a full checkout.

```bash
# From the repo root
npm run build      --workspace restura-vscode   # one-shot bundle → extension/vscode/out
npm run watch      --workspace restura-vscode   # rebuild on change
npm run type-check --workspace restura-vscode
npm run test:unit  --workspace restura-vscode   # vitest (also run by `npm run test:workspaces`)
npm run test:integration --workspace restura-vscode   # @vscode/test-cli in a real VS Code host
npm run package    --workspace restura-vscode   # vsce package → .vsix
```

To try a local build, install the packaged file with `code --install-extension extension/vscode/restura-vscode-<version>.vsix`. Releases are published from a `vscode-v*` tag by `.github/workflows/extension-vscode-release.yml`; see [ADR 0025](../../docs/adr/0025-vscode-extension.md) for the design.

## Roadmap

Two further offerings are planned but not yet shipped:

- **OpenAPI contract drift** — generate requests from a spec in your repo and flag requests that drift from the contract. (Blocked on a Node-safe spec loader.)
- **One-click MCP registration** — register Restura's MCP server into the workspace MCP config. (Blocked on the headless MCP context loader.)

## License

MIT
