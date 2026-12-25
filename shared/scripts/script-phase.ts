/**
 * The script phase runner: run ONE pre-request or test script and fold what it
 * did back into the caller's scope.
 *
 * Every Protocol (HTTP, gRPC, MCP) and the CLI run scripts the same way: build a
 * sandbox with the right scopes and host, execute, then apply the variable,
 * collection and globals writes and read the flow control (`skipRequest`,
 * `setNextRequest`). That is this module. What differs is the host the sandbox
 * gets, which is the explicit {@link ScriptPhaseHost}: the renderer's (sub-requests,
 * cookie jar, vault, judge, the app's globals) or none (the CLI).
 *
 * The phase result is the shape the Collection run fold reads
 * (`shared/collection-run/verdict.ts`).
 */

import type { PhaseOutcome } from '../collection-run/verdict';
import { applyVarMutations } from '../collections/variable-mutations';
import type { ResponseVariable } from '../types/scripts';
import { evaluateResponseVariables, type ResponseVariableWrites } from './response-variables';
import type { RunScript } from './run-script';
import type {
  PmExecutionLocation,
  PmRequestInfo,
  ScriptContext,
  ScriptHostBridges,
  ScriptResult,
} from './script-executor-types';

export type ScriptPhaseName = 'prerequest' | 'test';

/** What a host gives a script: where it runs, bridges to the outside world, and its globals scope. */
export interface ScriptPhaseHost {
  /** Runs the sandbox: in this thread, or in a worker (see `run-script.ts`). */
  run: RunScript;
  /** Aborting it stops the running script: the phase rejects and none of its writes apply. */
  signal?: AbortSignal | undefined;
  /** `rs.sendRequest`, `rs.cookies`, `rs.vault`, `rs.judge`. Absent: scripts that call them fail with a clear error. */
  bridges?: ScriptHostBridges | undefined;
  /** The `pm.globals` map to start from. Absent: the host has no globals. */
  globals?: (() => Record<string, string>) | undefined;
  /** Apply `pm.globals` writes. Absent: they are dropped. */
  applyGlobalsMutations?: ((mutations: Record<string, string | null>) => void) | undefined;
}

export interface ScriptPhaseInput {
  phase: ScriptPhaseName;
  /** May be empty for a request that only sets response variables. */
  script: string;
  /**
   * Test phase: variables to set from the response before `script` runs, so the
   * script and every later request see them.
   */
  responseVariables?: readonly ResponseVariable[] | undefined;
  /** What `rs.request` / `rs.response` expose. */
  request?: ScriptContext['request'];
  response?: ScriptContext['response'];
  /** The variables the script starts with (`pm.variables` / `pm.environment`). */
  envVars: Record<string, string>;
  /**
   * The active environment's own values: `pm.environment` reads only these
   * (Postman). Absent: `pm.environment` reads `envVars`, and a `pm.globals`
   * write is shadowed by any `envVars` value that differs from the global's.
   */
  environmentVars?: Record<string, string> | undefined;
  collectionVars?: Record<string, string> | undefined;
  iterationData?: Record<string, unknown> | undefined;
  /** `eventName` is set from `phase`. */
  info?: Omit<PmRequestInfo, 'eventName'> | undefined;
  location?: PmExecutionLocation | undefined;
  host: ScriptPhaseHost;
  /**
   * Fold the script's writes into `into` once it finishes: its variables
   * (`on-success` skips a script that failed, `always` keeps partial writes) and
   * its `pm.collectionVariables` writes, so the rest of this request sees them.
   */
  absorb?: { into: Record<string, string>; variables: 'on-success' | 'always' } | undefined;
  /** Runs right after the script, before anything is applied; throw to abandon it (cancellation). */
  afterRun?: (() => void) | undefined;
}

export interface ScriptPhaseResult {
  /** The executor's full result (logs, visualization, request metadata, ...). */
  result: ScriptResult;
  /** The result in the shape the run fold reads. */
  outcome: PhaseOutcome;
  /** `pm.execution.skipRequest()` was called. Whether it is honoured is the caller's call. */
  skipRequested: boolean;
}

/**
 * Fold the variable map a script left (`after`) into `into`: its writes are
 * applied, and a key removed by `pm.environment.unset` (recorded in
 * `environmentUnsets`) is removed, so the unset reaches the request being sent.
 * `pm.variables.unset` only clears the script-local value (Postman semantics):
 * the environment value stays visible, so `into` keeps it. Every host (app
 * protocols and the CLI) folds this way.
 */
export function absorbScriptVariables(
  into: Record<string, string>,
  after: Record<string, string>,
  environmentUnsets: Record<string, string | null> | undefined
): void {
  Object.assign(into, after);
  for (const [key, value] of Object.entries(environmentUnsets ?? {})) {
    if (value === null && !Object.hasOwn(after, key)) delete into[key];
  }
}

/**
 * Fold `pm.globals` writes into the send-time map `into`, so a pre-request
 * `pm.globals.set` reaches the request being sent — unless a higher-precedence
 * scope (environment, collection/folder, iteration data, or this script's own
 * `pm.variables` / `pm.environment` write) defines the key, which still wins.
 * `start` is the variable map as the script began, `globalsAtStart` the globals.
 */
export function absorbGlobalsMutations(
  into: Record<string, string>,
  mutations: Record<string, string | null>,
  scopes: {
    start: Record<string, string>;
    after: Record<string, string> | undefined;
    globalsAtStart: Record<string, string>;
    environmentVars?: Record<string, string> | undefined;
    collectionVars?: Record<string, string> | undefined;
    iterationData?: Record<string, unknown> | undefined;
  }
): void {
  const { start, after, globalsAtStart } = scopes;
  for (const [key, value] of Object.entries(mutations)) {
    const shadowed =
      (scopes.environmentVars !== undefined && Object.hasOwn(scopes.environmentVars, key)) ||
      (scopes.collectionVars !== undefined && Object.hasOwn(scopes.collectionVars, key)) ||
      (scopes.iterationData !== undefined && Object.hasOwn(scopes.iterationData, key)) ||
      // Another scope (folder, environment) put a value above the global's.
      (Object.hasOwn(start, key) &&
        (!Object.hasOwn(globalsAtStart, key) || start[key] !== globalsAtStart[key])) ||
      // The script wrote it locally / to the environment.
      (after !== undefined && after[key] !== start[key]);
    if (shadowed) continue;
    if (value === null) delete into[key];
    else into[key] = value;
  }
}

/** The input the script starts from once the response variables are set. */
function withResponseVariables(
  input: ScriptPhaseInput,
  writes: ResponseVariableWrites
): ScriptPhaseInput {
  return {
    ...input,
    envVars: { ...input.envVars, ...writes.all },
    ...(input.environmentVars
      ? { environmentVars: { ...input.environmentVars, ...writes.environment } }
      : {}),
    collectionVars: { ...input.collectionVars, ...writes.collection },
  };
}

/** Report the response variables on the script's result, a script write to the same key winning. */
function mergeResponseVariables(
  result: ScriptResult,
  writes: ResponseVariableWrites,
  startVars: Record<string, string>
): ScriptResult {
  const variables = { ...result.variables };
  // A `request` value ends here, and one kept in the collection (by its row or by
  // the script) lives in that layer, so neither stays a variable write: put back
  // what the name held, unless the script wrote the variable itself.
  const below = { ...startVars, ...writes.environment, ...writes.runtime };
  const moved = result.collectionMutations ?? {};
  for (const name of Object.keys(writes.runtime))
    if (Object.hasOwn(moved, name)) delete below[name];
  for (const name of Object.keys(writes.all)) {
    const leaves = [writes.request, writes.collection, moved].some((m) => Object.hasOwn(m, name));
    if (!leaves) continue;
    if (variables[name] !== writes.all[name]) continue;
    if (Object.hasOwn(below, name)) variables[name] = below[name] as string;
    else delete variables[name];
  }
  // The session keeps what the script left: its overwrite, or nothing after an
  // unset or a move to the collection.
  const runtime: Record<string, string> = {};
  for (const name of Object.keys(writes.runtime)) {
    const value = variables[name];
    if (value !== undefined && !Object.hasOwn(moved, name)) runtime[name] = value;
  }
  const merged = <T>(own: Record<string, string>, script: Record<string, T> | undefined) => ({
    ...own,
    ...script,
  });
  const environment = merged(writes.environment, result.environmentMutations);
  const collection = merged(writes.collection, result.collectionMutations);
  return {
    ...result,
    variables,
    logs: [...writes.logs, ...result.logs],
    responseVariables: writes.outcomes,
    ...(Object.keys(runtime).length > 0 ? { runtimeWrites: runtime } : {}),
    ...(Object.keys(environment).length > 0 ? { environmentMutations: environment } : {}),
    ...(Object.keys(collection).length > 0 ? { collectionMutations: collection } : {}),
  };
}

export async function runScriptPhase(phaseInput: ScriptPhaseInput): Promise<ScriptPhaseResult> {
  const { run, signal } = phaseInput.host;
  const writes = await evaluateResponseVariables(
    phaseInput.responseVariables,
    phaseInput.response,
    run,
    signal
  );
  const input = writes ? withResponseVariables(phaseInput, writes) : phaseInput;
  const { host } = input;
  const globalVars = host.globals?.();
  const startVars = { ...input.envVars };
  const options = {
    envVars: input.envVars,
    ...(input.environmentVars ? { environmentVars: input.environmentVars } : {}),
    ...(globalVars ? { globalVars } : {}),
    collectionVars: { ...(input.collectionVars ?? {}) },
    iterationData: { ...(input.iterationData ?? {}) },
    info: { ...input.info, eventName: input.phase },
    ...(input.location ? { location: input.location } : {}),
    ...(host.bridges ? { host: host.bridges } : {}),
  };
  const ran: ScriptResult = input.script.trim()
    ? await run({
        options,
        script: input.script,
        context: {
          ...(input.request ? { request: input.request } : {}),
          ...(input.response ? { response: input.response } : {}),
        },
        signal,
      })
    : { success: true, logs: [], errors: [], variables: startVars };
  const result = writes ? mergeResponseVariables(ran, writes, phaseInput.envVars) : ran;
  input.afterRun?.();

  const { absorb } = input;
  if (absorb && (result.success || absorb.variables === 'always') && result.variables) {
    absorbScriptVariables(absorb.into, result.variables, result.environmentMutations);
    // A later phase of this request (the test script) sees this one's
    // `pm.environment` writes through its environment view too.
    if (phaseInput.environmentVars)
      applyVarMutations(phaseInput.environmentVars, result.environmentMutations);
  }
  if (result.globalsMutations) {
    host.applyGlobalsMutations?.(result.globalsMutations);
    if (absorb && (result.success || absorb.variables === 'always')) {
      absorbGlobalsMutations(absorb.into, result.globalsMutations, {
        start: startVars,
        after: result.variables,
        globalsAtStart: globalVars ?? {},
        environmentVars: input.environmentVars,
        collectionVars: input.collectionVars,
        iterationData: input.iterationData,
      });
    }
  }
  // The request is built after the pre-request phase, so collection writes must
  // take part in substitution for it as well as for later requests.
  if (absorb && result.collectionMutations)
    applyVarMutations(absorb.into, result.collectionMutations);

  return {
    result,
    outcome: {
      assertions: result.tests ?? [],
      errors: result.errors,
      execution: result.execution,
    },
    skipRequested: result.execution?.skipRequested === true,
  };
}
