/**
 * MCP server test bench: spec checks the base conformance run (#911) leaves
 * out, from MCP 2025-11-25 and the current revision, 2026-07-28.
 *
 *  - Tool names: 1-128 chars of A-Z a-z 0-9 _ - . (Server > Tools > Tool Names;
 *    the same rule in both revisions).
 *  - Tasks (2025-11-25 sessions only): `execution.taskSupport` values, tools
 *    that need tasks on a server that does not offer them, and the task
 *    methods' error codes for an unknown task id (-32602). 2026-07-28 moved
 *    tasks out of the core into the `io.modelcontextprotocol/tasks` extension
 *    (no `capabilities.tasks`, no `tasks/list`), so these checks do not apply.
 *  - Error handling (both revisions): an unknown tool is a protocol error
 *    (-32602), and invalid arguments are a tool execution error
 *    (`isError: true`) a model can read.
 *
 * Unknown-tool and unknown-task probes use random names and ids, so they
 * never reach a real tool or task. The invalid-arguments probe calls only
 * tools the sample-call policy already allows (read-only or approved, never
 * destructive) with arguments the schema rejects; a server that does not
 * validate inputs will run that tool with them.
 */

import { isRecord } from '../object-keys';
import type { McpToolDescriptor } from '../types/streaming';
import type {
  McpConformanceSession,
  McpFindingSeverity,
  McpSampleCallMode,
} from './mcp-conformance';
import { decideSample } from './mcp-conformance-samples';
import { errCode, errMessage } from './mcp-conformance-text';

type Add = (severity: McpFindingSeverity, code: string, message: string, subject?: string) => void;

const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;
const TASK_SUPPORT = new Set(['forbidden', 'optional', 'required']);
const TASK_STATUS = new Set(['working', 'input_required', 'completed', 'failed', 'cancelled']);
const INVALID_PARAMS = -32602;
/** Tools probed with invalid arguments per run. */
const MAX_INVALID_ARG_PROBES = 5;
const MAX_TASK_ITEM_CHECKS = 20;
/** The revision that made input validation errors tool results (`isError`), not -32602. */
const TOOL_ERROR_REVISION = '2025-11-25';
/** The revision that moved tasks from the core protocol into an extension. */
const TASKS_EXTENSION_REVISION = '2026-07-28';

/** Whether a session runs the core (2025-11-25) tasks that these checks grade. */
function hasCoreTasks(protocolVersion: string): boolean {
  return protocolVersion < TASKS_EXTENSION_REVISION;
}

/** Whether the server lets clients run `tools/call` as a task. */
function serverRunsToolTasks(caps: Record<string, unknown> | undefined): boolean {
  const tasks = caps?.tasks;
  if (!isRecord(tasks) || !isRecord(tasks.requests)) return false;
  const tools = tasks.requests.tools;
  return isRecord(tools) && isRecord(tools.call);
}

/**
 * Name format and task-support checks over the raw `tools/list` entries.
 * Returns the tools that require task execution (a plain call rightly fails).
 */
export function checkToolExtras(
  raw: unknown[],
  caps: Record<string, unknown> | undefined,
  add: Add,
  protocolVersion = ''
): Set<string> {
  const coreTasks = hasCoreTasks(protocolVersion);
  const toolTasks = serverRunsToolTasks(caps);
  const taskOnly = new Set<string>();
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.name !== 'string' || !entry.name) continue;
    const name = entry.name;
    if (!TOOL_NAME.test(name)) {
      add(
        'warning',
        'tools.name-format',
        'Tool names should be 1-128 characters of letters, digits, _, - or . (no spaces)',
        name
      );
    }
    if (!('execution' in entry)) continue;
    if (!isRecord(entry.execution)) {
      if (!coreTasks) continue;
      add('error', 'tools.execution-malformed', 'execution must be an object', name);
      continue;
    }
    const support = entry.execution.taskSupport;
    if (support === 'required') taskOnly.add(name);
    // Tasks became an extension in 2026-07-28: the core capability checks below no longer apply.
    if (support === undefined || !coreTasks) continue;
    if (typeof support !== 'string' || !TASK_SUPPORT.has(support)) {
      add(
        'error',
        'tools.task-support-invalid',
        'execution.taskSupport must be "forbidden", "optional" or "required"',
        name
      );
    } else if (support !== 'forbidden' && !toolTasks) {
      add(
        support === 'required' ? 'error' : 'info',
        'tasks.tool-calls-not-declared',
        support === 'required'
          ? 'Tool requires task execution, but the server does not declare capabilities.tasks.requests.tools.call, so clients may never call it'
          : 'Tool offers task execution, but the server does not declare capabilities.tasks.requests.tools.call, so clients will not use it',
        name
      );
    }
  }
  return taskOnly;
}

/** A request that must fail with -32602 (Invalid params). */
async function expectInvalidParams(
  session: McpConformanceSession,
  method: string,
  params: unknown,
  code: string,
  add: Add
): Promise<void> {
  try {
    await session.request(method, params);
    add('error', `${code}-accepted`, `${method} answered an unknown task id with success`, method);
  } catch (err) {
    const got = errCode(err);
    if (got !== INVALID_PARAMS) {
      add(
        'warning',
        `${code}-code`,
        `${method} for an unknown task id returned ${got === undefined ? 'a non-JSON-RPC error' : `code ${got}`}, expected -32602 (Invalid params)`,
        method
      );
    }
  }
}

async function probeTasks(session: McpConformanceSession, tasks: unknown, add: Add): Promise<void> {
  if (!isRecord(tasks)) {
    add('error', 'capabilities.malformed', 'capabilities.tasks must be an object', 'tasks');
    return;
  }
  const unknownId = `restura-conformance-${crypto.randomUUID()}`;
  await expectInvalidParams(session, 'tasks/get', { taskId: unknownId }, 'tasks.unknown-id', add);
  if (isRecord(tasks.cancel)) {
    await expectInvalidParams(
      session,
      'tasks/cancel',
      { taskId: unknownId },
      'tasks.cancel-unknown-id',
      add
    );
  }
  if (!isRecord(tasks.list)) return;
  let res: unknown;
  try {
    res = await session.request('tasks/list');
  } catch (err) {
    add('error', 'tasks.list-failed', `tasks/list failed: ${errMessage(err)}`, 'tasks/list');
    return;
  }
  if (!isRecord(res) || !Array.isArray(res.tasks)) {
    add('error', 'tasks.list-malformed', 'tasks/list result is missing the "tasks" array');
    return;
  }
  for (const [index, task] of res.tasks.slice(0, MAX_TASK_ITEM_CHECKS).entries()) {
    const ok =
      isRecord(task) &&
      typeof task.taskId === 'string' &&
      typeof task.status === 'string' &&
      TASK_STATUS.has(task.status) &&
      typeof task.createdAt === 'string' &&
      typeof task.lastUpdatedAt === 'string';
    if (!ok) {
      add(
        'error',
        'tasks.task-malformed',
        'A listed task needs a string taskId, a known status, createdAt and lastUpdatedAt',
        // Task ids can act as handles: name the position, not the id, in a shareable report.
        `tasks[${index}]`
      );
    }
  }
}

/** Calling a tool that does not exist must be a protocol error, never a run. */
async function probeUnknownTool(session: McpConformanceSession, add: Add): Promise<void> {
  const name = `restura-conformance-missing-${crypto.randomUUID()}`;
  try {
    const res = await session.request('tools/call', { name, arguments: {} });
    if (isRecord(res) && res.isError === true) {
      add(
        'warning',
        'tools.unknown-tool-not-protocol-error',
        'An unknown tool should be a JSON-RPC error (-32602), not a tool result with isError'
      );
    } else {
      add(
        'error',
        'tools.unknown-tool-accepted',
        'Server answered a call to an unknown tool with success'
      );
    }
  } catch (err) {
    const got = errCode(err);
    if (got !== undefined && got !== INVALID_PARAMS) {
      add(
        'info',
        'tools.unknown-tool-code',
        `An unknown tool returned JSON-RPC code ${got}; the spec example uses -32602`
      );
    }
  }
}

/** Arguments missing a required property must come back as `isError: true`. */
async function probeInvalidArguments(
  session: McpConformanceSession,
  tools: McpToolDescriptor[],
  mode: McpSampleCallMode,
  approved: Set<string>,
  add: Add,
  taskOnly: ReadonlySet<string>,
  signal?: AbortSignal
): Promise<void> {
  const counts = new Map<string, number>();
  for (const t of tools) counts.set(t.name, (counts.get(t.name) ?? 0) + 1);
  const targets = tools
    .filter((tool) => {
      const required = isRecord(tool.inputSchema) ? tool.inputSchema.required : undefined;
      return (
        // A tool that needs task execution rightly refuses a plain call.
        !taskOnly.has(tool.name) &&
        counts.get(tool.name) === 1 &&
        Array.isArray(required) &&
        required.length > 0 &&
        decideSample(tool, mode, approved).call
      );
    })
    .slice(0, MAX_INVALID_ARG_PROBES);
  for (const tool of targets) {
    if (signal?.aborted) return;
    try {
      const res = await session.request('tools/call', { name: tool.name, arguments: {} });
      if (!isRecord(res) || res.isError !== true) {
        add(
          'warning',
          'tools.invalid-args-accepted',
          'Accepted a call missing its required arguments; servers must validate tool inputs',
          tool.name
        );
      }
    } catch (err) {
      const got = errCode(err);
      add(
        'info',
        'tools.invalid-args-protocol-error',
        got === INVALID_PARAMS
          ? 'Invalid arguments came back as a JSON-RPC error; return them as a tool result with isError: true so a model can correct itself'
          : `Invalid arguments failed with ${got === undefined ? errMessage(err) : `JSON-RPC code ${got}`}; return a tool result with isError: true`,
        tool.name
      );
    }
  }
}

/** Error-handling and task probes for one connected session. */
export async function probeServerErrors(
  session: McpConformanceSession,
  caps: Record<string, unknown> | undefined,
  tools: McpToolDescriptor[],
  opts: { sampleCalls: McpSampleCallMode; approved: Set<string>; signal?: AbortSignal },
  add: Add,
  taskOnly: ReadonlySet<string> = new Set()
): Promise<void> {
  if (!caps) return;
  // Once the run is stopped every request fails: those failures say nothing about the server.
  const live: Add = (...finding) => {
    if (!opts.signal?.aborted) add(...finding);
  };
  if ('tasks' in caps && hasCoreTasks(session.protocolVersion)) {
    await probeTasks(session, caps.tasks, live);
  }
  if (!('tools' in caps) || opts.signal?.aborted) return;
  await probeUnknownTool(session, live);
  // Earlier revisions answered invalid arguments with -32602; only grade the current rule.
  if (opts.sampleCalls !== 'off' && session.protocolVersion >= TOOL_ERROR_REVISION) {
    await probeInvalidArguments(
      session,
      tools,
      opts.sampleCalls,
      opts.approved,
      live,
      taskOnly,
      opts.signal
    );
  }
}
