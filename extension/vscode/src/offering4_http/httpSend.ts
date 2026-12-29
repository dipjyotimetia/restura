import { readMachineValue } from '../../../../cli/src/runner/httpFileDisk';
import { encodeBasicCredentials } from '../../../../shared/auth/basic-credentials';
import { resolveAuthVariables } from '../../../../shared/auth/resolve-variables';
import {
  type HttpEnvironment,
  type HttpFileEnvironmentRead,
  type HttpFilePlan,
  type HttpFileResponse,
  httpFileBlock,
  httpFileHelper,
  httpFileHelperValue,
  httpFileOverridden,
  httpFileUses,
  type ReadHttpFileEnvironment,
  resolveHttpFileSend,
} from '../../../../shared/collections/http-file';
import { mergeIncrementalGraphQLResponse } from '../../../../shared/graphql/incremental-response';
import { executeHttpProxy } from '../../../../shared/protocol/http-proxy';
import { prepareHttpRequest, toRequestSpec } from '../../../../shared/protocol/http-request';
import type { NormalizedResponse } from '../../../../shared/protocol/types';
import { maskText } from '../../../../shared/secrets/mask-values';
import { replaceVariableTokens } from '../../../../shared/variables/tokens';
import { createNodeFetcher } from '../util/nodeFetcher';
import type { HttpDocument, OpenHttpDocument } from './httpDocument';

const TIMEOUT_MS = 30_000;

export interface HttpSendOptions {
  allowLocalhost: boolean;
  allowPrivateIPs: boolean;
  environment: HttpEnvironment & { warnings?: string[] };
  /** Names the user let this file read from the machine or from `.env`. */
  allowedNames: ReadonlySet<string>;
  responses: ResponseMemory;
  signal?: AbortSignal;
}

export type HttpSendOutcome =
  | { ok: true; response: NormalizedResponse; warnings: string[]; url: string }
  | {
      ok: false;
      error: string;
      warnings: string[];
      /** The request that has to be sent first. */
      sendFirst?: HttpFilePlan;
    };

/** The last response of each `# @name`d request of one file, for the ones below it. */
export class ResponseMemory {
  private readonly responses = new Map<string, HttpFileResponse>();

  /** Ids change with each reading of the file. The name and its position among equal ones stay. */
  private key({ doc, plans }: HttpDocument, id: string): string | undefined {
    const at = plans.findIndex((plan) => plan.id === id);
    const name = doc.requests[at]?.refName;
    if (!name) return undefined;
    return `${name}#${doc.requests.slice(0, at).filter((r) => r.refName === name).length}`;
  }

  get(document: HttpDocument, id: string): HttpFileResponse | undefined {
    const key = this.key(document, id);
    return key === undefined ? undefined : this.responses.get(key);
  }

  delete(document: HttpDocument, id: string): void {
    const key = this.key(document, id);
    if (key !== undefined) this.responses.delete(key);
  }

  set(document: HttpDocument, id: string, response: NormalizedResponse): void {
    const key = this.key(document, id);
    if (key === undefined) return;
    this.responses.set(key, {
      status: response.status,
      headers: response.headers,
      body: response.body,
      ...(response.bodyEncoding === 'base64' ? { binary: true } : {}),
    });
  }
}

/** What the request reads from the machine, with the environment's values in place. */
export function machineReads(
  plan: HttpFilePlan,
  variables: Readonly<Record<string, string>>
): HttpFileEnvironmentRead[] {
  return [...httpFileUses(plan, variables)].flatMap((name) => {
    const helper = name.startsWith('$') ? httpFileHelper(name) : undefined;
    return helper?.kind === 'environment' ? [helper] : [];
  });
}

/** Sends one request of a `.http` file through the shared protocol core. */
export async function sendHttpFileRequest(
  document: OpenHttpDocument,
  plan: HttpFilePlan,
  opts: HttpSendOptions
): Promise<HttpSendOutcome> {
  const { environment, responses } = opts;
  const known = environment.variables;
  const uses = httpFileUses(plan, known);
  const warnings = [
    ...plan.issues
      .filter(({ effect, kind }) => effect === 'note' && kind !== 'confirm')
      .map(({ line, message }) => `line ${line}: ${message}`),
    ...httpFileOverridden(plan, known).map(
      ({ name, line }) => `line ${line}: @${name} is not used: the environment sets it`
    ),
    ...(environment.warnings ?? []),
  ];
  const secrets = new Set(environment.secrets);
  const fail = (error: string, sendFirst?: HttpFilePlan): HttpSendOutcome => ({
    ok: false,
    error: maskText(error, secrets),
    warnings,
    ...(sendFirst ? { sendFirst } : {}),
  });

  const request = document.collection.items.find((item) => item.request?.id === plan.id)?.request;
  if (request?.type !== 'http') return fail('This request is no longer in the file.');
  const blocked = httpFileBlock(plan);
  if (blocked !== undefined) return fail(blocked);
  if (request.preRequestScript) {
    return fail(
      'This request has a pre-request script, which can change it, and Send runs no scripts. Use "Run test".'
    );
  }
  if (request.testScript) {
    warnings.push('Send does not run scripts or tests. Use "Run test" for those.');
  }

  const missing = plan.needs.find(
    ({ token, source }) => uses.has(token) && !responses.get(document, source.id)
  );
  if (missing) return fail(`Send ${missing.source.name} first`, missing.source);

  const readEnvironment: ReadHttpFileEnvironment = (read) => {
    if (!opts.allowedNames.has(read.name))
      return { refusal: `this file may not read ${read.name}` };
    const answer = readMachineValue(read, document.folder);
    if ('value' in answer) secrets.add(answer.value);
    return answer;
  };
  const {
    vars,
    refusal,
    warnings: literal,
  } = resolveHttpFileSend(plan, {
    known,
    response: (id) => responses.get(document, id),
    readEnvironment,
    unusable: environment.unusable,
  });
  if (refusal !== undefined) return fail(refusal);

  const resolve = (text: string) =>
    replaceVariableTokens(text, (name, raw) => {
      if (name.startsWith('$')) return httpFileHelperValue(name, readEnvironment) ?? raw;
      return Object.hasOwn(vars, name) ? (vars[name] ?? raw) : raw;
    });
  const prepared = prepareHttpRequest(request, resolve);
  if (!prepared.ok) {
    return fail(
      'error' in prepared
        ? prepared.error
        : `{{${prepared.unresolvedHost}}} has no value. Set it with @${prepared.unresolvedHost} = … or choose an environment.`
    );
  }
  warnings.push(...literal.map(({ message }) => message));

  const spec = toRequestSpec(
    prepared,
    resolveAuthVariables(request.auth, resolve),
    {
      // A .http file holds plain text only.
      readSecret: (value) => (typeof value === 'string' ? value : undefined),
      encodeBasic: encodeBasicCredentials,
    },
    TIMEOUT_MS
  );
  const access = { allowLocalhost: opts.allowLocalhost, allowPrivateIPs: opts.allowPrivateIPs };
  const result = await executeHttpProxy(spec, createNodeFetcher(access), {
    ...access,
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  if (!result.ok) {
    // The earlier answer is out of date, as in the CLI.
    responses.delete(document, plan.id);
    return fail(result.payload.error);
  }
  const response = prepared.graphql
    ? mergeIncrementalGraphQLResponse(result.response)
    : result.response;
  responses.set(document, plan.id, response);
  return { ok: true, response, warnings, url: maskText(spec.url, secrets) };
}
