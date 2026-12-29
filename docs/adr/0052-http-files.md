# ADR 0052: Running `.http` Files as They Are

**Status:** Accepted, 2026-12-29

## Context

Many repositories hold `.http` files for the VS Code REST Client, JetBrains IDEs or Visual Studio. Restura could import them, which makes a copy that no longer follows the file. Issue [#1595](https://github.com/dipjyotimetia/restura/issues/1595) asks to run the file itself, in CI and in the editor.

The three tools share a core and disagree outside it. The file also comes with the repository, so whoever writes it decides what is read and where it is sent.

## Decision

1. **Send what the author's editor would send, or don't and say why.** A construct that would change the request blocks that request. One that only matters afterwards is a note. Both have a line number.
2. **One parser, one plan.** `shared/collections/http-file/` turns the file into a Collection, plus a plan for each request: its variables, the responses it reads and the reasons not to send it. The CLI, the VS Code extension and the importer use it. The CLI and the extension build the wire request with `shared/protocol/http-request.ts`.
3. **The chosen environment beats `@variables`**, as in JetBrains IDEs. The REST Client and Visual Studio do the opposite. In CI, an environment that a file could override would be of no use. A note names each variable that this replaces.
4. **A value from an earlier response comes from the same iteration.** The requests it needs run first, also with `--line`. A missing value stops the request.
5. **The file gets nothing from the machine by itself.**
   - A name from the process environment or `.env` needs `--allow-env`, or a yes in VS Code for that file and name.
   - `http-client.env.json` never expands `${NAME}`, and no other shape is accepted under that name. A file chosen with `restura.env` can, after a yes for each name: a workspace can set that itself.
   - A body can only name files inside the project, links followed, and never files that usually hold credentials. The project is the working directory or workspace folder, or a Git repository below it. The same limit goes for private environment files, `.env`, and an environment file that VS Code finds by itself or that the workspace settings choose.
   - Values from a private file or the machine are masked in reports, messages and the response panel's title, also URL- or Base64-encoded.
6. **Limits for a hostile file.** VS Code reads every `.http` file of a trusted workspace. A file over 1 MB is not parsed, parsing takes linear time, and variables have a limit on depth, number and size.

## Considered options

- **Import, then run.** Nothing new to maintain, but the copy goes stale and the environments and references are lost.
- **Run JetBrains response handlers.** That needs their `client` API. A partial one would let a test pass that fails in the IDE, so handlers are a note.
- **Ignore what isn't supported.** Requests would go out that the author never wrote.

## Consequences

- **Send** in VS Code runs no scripts. A request with a pre-request script needs **Run test**.
- The CLI keeps no cookies, and says so when a later request would have sent one.
- Other commands that read collections refuse `.http` files.
- One approval of a name covers `.env` and the process environment, and stays when the file changes.
- Values of fewer than 4 characters are not masked.
- Not done: `import` and `run` of other files, response handlers, and `@prompt`.
