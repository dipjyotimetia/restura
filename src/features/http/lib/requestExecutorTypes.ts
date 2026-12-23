/** Result types of the HTTP request executor (split out of requestExecutor.ts). */

import type { ScriptResult } from '@/features/scripts/lib/scriptExecutor';
import type { Response as ApiResponse, HttpRequest } from '@/types';
import type { RequestEvidence } from './requestEvidence';
import type { HttpStreamEvent } from './streamingResponseReader';

export interface RequestExecutionResult {
  response: ApiResponse;
  regressionToken?: string;
  /** True only when the parent proxy transport returned a response. */
  transportOk: boolean;
  scriptResult?: {
    preRequest?: ScriptResult;
    test?: ScriptResult;
  };
  envVars?: Record<string, string>;
  /**
   * The URL handed to the transport, after `{{var}}` substitution (desktop secret
   * tokens stay opaque, and a dynamic is the value actually generated). Query
   * params are carried separately in `sentParams`.
   */
  sentUrl: string;
  sentHeaders: Record<string, string>;
  /** The full URL and headers for the console, secret values masked. Absent when nothing was sent. */
  evidence?: RequestEvidence;
  /**
   * The raw-text body as sent, after `{{var}}` substitution (desktop secret
   * tokens stay opaque). Lets callers map server coordinates — e.g. GraphQL
   * error locations — back onto the unsubstituted editor text.
   */
  sentBody?: string;
  /** Query params as sent, after `{{var}}` substitution (e.g. a GraphQL GET's `query`). */
  sentParams?: Record<string, string>;
  refreshedAuth?: HttpRequest['auth'];
  /** Non-fatal problems the caller should surface (e.g. a failed OAuth2 token refresh). */
  warnings?: string[];
  /**
   * `pm.collectionVariables.set/unset` mutations from either script phase,
   * merged (test phase wins on conflict). Callers persist these back to the
   * owning collection's `variables` — see `useCollectionStore.
   * applyCollectionVarMutations`. Undefined when neither script touched
   * `pm.collectionVariables`.
   */
  collectionVarsMutations?: Record<string, string | null>;
  /**
   * `pm.environment.set/unset` mutations from either script phase, merged (test
   * phase wins on conflict). Callers persist these to the active environment —
   * see `persistScriptEnvironmentMutations`. Undefined when neither script wrote
   * to `pm.environment`.
   */
  environmentMutations?: Record<string, string | null>;
}

export interface StreamingExecutionResult {
  /** Async iterable of stream events, drained by `StreamingResponseViewer`. */
  events: AsyncIterable<HttpStreamEvent>;
  /** Status + headers, available as soon as the upstream response begins. */
  responseMeta: {
    status: number;
    statusText: string;
    headers: Record<string, string>;
    /** Every upstream Set-Cookie, one entry each (from the Worker side channel). */
    setCookies?: string[];
  };
  /**
   * True when the pre-request script called `pm.execution.skipRequest()`:
   * nothing was sent, `events` is empty and `finish` runs no test script.
   */
  skipped?: boolean;
  scriptResult?: { preRequest?: ScriptResult };
  /** The URL / headers handed to the transport (as on `RequestExecutionResult`). */
  sentUrl: string;
  sentHeaders: Record<string, string>;
  evidence?: RequestEvidence;
  refreshedAuth?: HttpRequest['auth'];
  /** Non-fatal problems to surface (e.g. a failed OAuth2 token refresh). */
  warnings?: string[];
  /**
   * Call once the stream has ended (its terminal `end` / `error` event, after
   * every event was read): builds the response from the captured stream text
   * and runs the test script, as `executeRequest` does after a buffered body.
   * Throws if the signal was aborted (no test script runs after a cancel).
   */
  finish: (terminal: HttpStreamEvent | undefined) => Promise<StreamingCompletion>;
}

export interface StreamingCompletion
  extends Pick<
    RequestExecutionResult,
    | 'response'
    | 'envVars'
    | 'sentUrl'
    | 'sentHeaders'
    | 'collectionVarsMutations'
    | 'environmentMutations'
  > {
  scriptResult: { preRequest?: ScriptResult; test?: ScriptResult };
}
