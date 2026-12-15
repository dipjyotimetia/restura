---
title: Docs for agents
description: A focused documentation bundle for Restura agents, with runtime limits and CLI and MCP entry points.
---

Start with the smallest source that answers the question. Documentation describes behaviour; links to a CLI command or MCP tool are not permission to run it.

## Read the docs as text

- [Documentation index](/llms.txt): overview and links to the available text bundles.
- [Automation and agent reference](/_llms-txt/automation-and-agent-reference.txt): a focused bundle covering runtime support, the CLI, MCP server mode, workflows, and the state machine learning map.
- [Abridged docs](/llms-small.txt) and [broader docs](/llms-full.txt): generated from the same source as this site. Read [architecture decisions](/architecture/adrs/) separately; older decisions describe intent at the time, not current support.

## Choose the right execution surface

| Task | Read | Check before acting |
| --- | --- | --- |
| Send or debug a request in the app | [Capability matrix](/reference/capability-matrix/) and the relevant protocol guide | Specify web, self-hosted, or Desktop. A working Desktop feature does not imply browser support. |
| Run a collection or workflow in CI | [CLI reference](/reference/cli/) and [workflows](/guides/workflows/) | Check protocol support, the supported workflow profile, and which state or secrets the runner can read. |
| Connect a coding agent to Restura | [MCP server mode](/guides/mcp-server-mode/) | Restura acting as a server is different from Restura acting as an [MCP client](/protocols/mcp/). Confirm the exposed workspace and action before invoking a tool. |
| Understand an execution edge case | [State machine learning map](/architecture/learning/) | Follow the pinned implementation and tests. A bounded model is not proof of every runtime behaviour. |
| Check whether a feature has shipped | [Releases](https://github.com/dipjyotimetia/restura/releases) and [capability matrix](/reference/capability-matrix/) | Treat the [roadmap](/roadmap/) as a plan, not an execution contract. |

When reporting a result, name the runtime, command or UI action, source revision where relevant, and whether it was executed or only read from the docs. Keep request bodies, credentials, and internal endpoint details out of examples you share. Bucket sync is [opt-in and not a backup](/guides/s3-bucket-sync/).
