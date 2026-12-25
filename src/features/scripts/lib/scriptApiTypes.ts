'use client';

/**
 * Ambient TypeScript declarations for the script sandbox API, registered with
 * Monaco so the pre-request / test script editors get autocomplete, member
 * completion (`rs.`, `rs.response.`), hover docs and signature help.
 *
 * The sandbox (QuickJS, see `scriptExecutor.ts`) injects `rs` / `pm`,
 * `console`, `request`, `response`, `environment` and `globals` as **bare
 * globals** — so they are declared here as top-level `declare const`, NOT on
 * `interface Window`. This string MUST stay a plain ambient script: the moment
 * a top-level `import`/`export` appears it becomes a module and every
 * `declare const` stops being a global, silently killing completions.
 *
 * This is a hand-written IntelliSense aid, not a generated artifact — it may
 * drift from the live `rs`/`pm` object built in `scriptExecutor.ts`. Keep it
 * reasonably complete; accept that it can lag the runtime.
 */
export const SCRIPT_API_DTS = `
/** A variable scope (environment / globals / collection / data). */
interface ResturaVariableScope {
  /** Read a variable, or undefined if unset. */
  get(key: string): string | undefined;
  /**
   * Write a variable for this run. Values are stored as strings: an object or
   * array as JSON, \`undefined\` as an empty string, anything else via String().
   */
  set(key: string, value: unknown): void;
  /** Remove a variable. */
  unset(key: string): void;
  /** True if the variable is set. */
  has(key: string): boolean;
}

interface ResturaReplaceScope extends ResturaVariableScope {
  /** Fill in the \`{{name}}\` tokens of a text, \`{{$guid}}\` and the like included. */
  replaceIn(text: string): string;
}

/** Chai-style assertion chain returned by rs.expect(value). */
interface ResturaAssertion {
  /** Negate the next assertion. */
  not: ResturaAssertion;
  to: {
    not: ResturaAssertion;
    /** Strict equality (===). */
    equal(expected: unknown): void;
    /** Deep equality. */
    eql(expected: unknown): void;
    be: {
      /** Assert the value's type, e.g. 'string', 'number', 'object'. */
      a(type: string): void;
      an(type: string): void;
      /** Assert the value is exactly true. */
      true: void;
      /** Assert the value is exactly false. */
      false: void;
      /** Assert the value is null. */
      null: void;
      /** Assert the value is undefined. */
      undefined: void;
      /** Assert the value is truthy. */
      ok: void;
      /** Assert value < n. */
      below(n: number): void;
      /** Assert value > n. */
      above(n: number): void;
    };
    have: {
      /** Assert an own property exists (optionally equal to value). */
      property(name: string, value?: unknown): void;
      /** Assert .length === len. */
      length(len: number): void;
      /** Assert .length === len. */
      lengthOf(len: number): void;
    };
    /** Assert a string/array includes value. */
    include(value: unknown): void;
  };
}

/**
 * A response assertion. Read it as a property (\`rs.response.to.be.ok;\`) or
 * call it (\`rs.response.to.be.ok()\`): both assert.
 */
type ResturaPropertyAssertion = () => void;

/** Response assertions (rs.response.to, and negated as rs.response.to.not). */
interface ResturaResponseAssertions {
  have: {
    /** Assert the status code (a number) or the status text (a string). */
    status(expected: number | string): void;
    /** Assert a response header is present (optionally equal to value). */
    header(key: string, value?: string): void;
    /** Assert the body: non-empty, equal to a string, matching a RegExp, or deep-equal to an object (JSON). */
    body(value?: string | RegExp | object): void;
    /** Assert a JSON body; with a dotted path, that it exists (optionally equal to value). */
    jsonBody(path?: string | object, value?: unknown): void;
  };
  be: {
    /** Assert status 200 exactly (use \`success\` for any 2xx). */
    readonly ok: ResturaPropertyAssertion;
    /** Assert the body parses as JSON. */
    readonly json: ResturaPropertyAssertion;
    /** Assert an HTML content-type. */
    readonly html: ResturaPropertyAssertion;
    /** Assert a non-empty body. */
    readonly withBody: ResturaPropertyAssertion;
    /** Assert a 1xx status. */
    readonly info: ResturaPropertyAssertion;
    /** Assert a 2xx status. */
    readonly success: ResturaPropertyAssertion;
    /** Assert a 3xx status. */
    readonly redirection: ResturaPropertyAssertion;
    /** Assert a 4xx status. */
    readonly clientError: ResturaPropertyAssertion;
    /** Assert a 5xx status. */
    readonly serverError: ResturaPropertyAssertion;
    /** Assert a 4xx or 5xx status. */
    readonly error: ResturaPropertyAssertion;
    /** Assert 202 / 204 / 400 / 401 / 403 / 404 / 406 / 429. */
    readonly accepted: ResturaPropertyAssertion;
    readonly withoutContent: ResturaPropertyAssertion;
    readonly badRequest: ResturaPropertyAssertion;
    readonly unauthorized: ResturaPropertyAssertion;
    readonly forbidden: ResturaPropertyAssertion;
    readonly notFound: ResturaPropertyAssertion;
    readonly notAcceptable: ResturaPropertyAssertion;
    readonly rateLimited: ResturaPropertyAssertion;
  };
}

/** Response assertions and accessors (rs.response). */
interface ResturaPmResponse {
  to: ResturaResponseAssertions & {
    /** Negate the next assertion. */
    not: ResturaResponseAssertions;
  };
  time: {
    /** Assert the response time is below \`ms\` milliseconds. */
    below(ms: number): void;
  };
  /** Parse and return the response body as JSON. */
  json(): any;
  /** Return the response body as text. */
  text(): string;
  /** HTTP status code. */
  readonly code: number;
  /** HTTP status text. */
  readonly status: string;
  /** Response time in milliseconds. */
  readonly responseTime: number;
  /** Response body size in bytes. */
  readonly responseSize: number;
  /** Body, header-block and total sizes in bytes. */
  size(): { body: number; header: number; total: number };
  /**
   * gRPC only: decoded google.rpc.Status error details (BadRequest, ErrorInfo,
   * RetryInfo, …). Unknown types carry \`raw\` base64. Empty when none.
   */
  readonly statusDetails: Array<{ type: string; value?: any; raw?: string; debug?: any }>;
  /** Response headers. Set-Cookie: get() returns every cookie joined with ", "; all() lists one row per cookie. */
  headers: ResturaHeaderList;
  /** gRPC: initial response metadata (alias of headers). */
  metadata: ResturaHeaderList;
  /** gRPC: trailing metadata (grpc-status, grpc-message, custom trailers). Empty for other protocols. */
  trailers: ResturaHeaderList;
  /** gRPC streams: every inbound message (parsed), collected before the test script runs. */
  messages: ResturaMessageList;
  /** Cookies this response set (parsed Set-Cookie fields; rs.cookies is the jar). */
  cookies: ResturaResponseCookies;
}

/** Streamed response messages (rs.response.messages). */
interface ResturaMessageList {
  all(): any[];
  count(): number;
  /** Message at index \`i\` (0-based). */
  idx(i: number): any;
  each(fn: (message: any, index: number) => void): void;
  toJSON(): any[];
}

/** A parsed Set-Cookie field. */
interface ResturaResponseCookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  expires?: string;
  maxAge?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: string;
}

/** Response header list (rs.response.headers). */
interface ResturaHeaderList {
  /** Case-insensitive header value. */
  get(name: string): string | undefined;
  /** Header present (optionally with this value — matches any single Set-Cookie). */
  has(name: string, value?: string): boolean;
  /** One { key, value } row per header field. */
  all(): Array<{ key: string; value: string }>;
  each(fn: (header: { key: string; value: string }) => void): void;
  toObject(): Record<string, string>;
}

/** Outgoing request header methods (rs.request.headers). Names are case-insensitive. */
interface ResturaRequestHeaderList {
  /** Add a header (one value per name: an existing one is replaced). */
  add(header: { key: string; value: string } | string): void;
  /** Add or replace a header. */
  upsert(header: { key: string; value: string }): void;
  /** Remove a header. */
  remove(name: string): void;
  get(name: string): string | undefined;
  has(name: string, value?: string): boolean;
  all(): Array<{ key: string; value: string }>;
  each(fn: (header: { key: string; value: string }) => void): void;
  toObject(): Record<string, string>;
  count(): number;
}

/** Cookies set by the response (rs.response.cookies). */
interface ResturaResponseCookies {
  /** Value of the named cookie (last one wins). */
  get(name: string): string | undefined;
  has(name: string): boolean;
  all(): ResturaResponseCookie[];
  toJSON(): ResturaResponseCookie[];
  each(fn: (cookie: ResturaResponseCookie) => void): void;
  toObject(): Record<string, string>;
}

/** Outgoing request as seen by the script (rs.request). */
interface ResturaPmRequest {
  /** Request URL. */
  url: string;
  /** HTTP method. */
  method: string;
  /**
   * Request headers: a plain map plus Postman's HeaderList methods (gRPC:
   * alias of metadata). Edits in a pre-request script are sent.
   */
  headers: Record<string, string> & ResturaRequestHeaderList;
  /** gRPC: outgoing metadata. Edits in a pre-request script are sent with the call. */
  metadata?: Record<string, string>;
  /** Request body (parsed when JSON, else raw). */
  body?: unknown;
}

/** Metadata about the current run (rs.info). */
interface ResturaPmInfo {
  /** Name of the request being executed. */
  readonly requestName: string;
  /** Id of the request being executed. */
  readonly requestId: string;
  /** 0-based iteration index (collection runner). */
  readonly iteration: number;
  /** Total iteration count (collection runner). */
  readonly iterationCount: number;
  /** Which script phase is running: 'prerequest' or 'test'. */
  readonly eventName: string;
}

/** Response headers of rs.sendRequest: the plain map plus case-insensitive lookups. */
type ResturaSendResponseHeaders = Record<string, string> & {
  get(name: string): string | undefined;
  has(name: string): boolean;
  toObject(): Record<string, string>;
};

/** Result of rs.sendRequest. */
interface ResturaSendResponse {
  code: number;
  status: string;
  headers: ResturaSendResponseHeaders;
  /** The body parsed as JSON (throws when it is not JSON). */
  json(): any;
  /** The body as text. */
  text(): string;
  /** Every Set-Cookie field, one entry each. */
  setCookies: string[];
  /** The Set-Cookie fields parsed. */
  cookies: ResturaResponseCookie[];
  body: unknown;
  responseTime: number;
  responseSize: number;
}

/** Callback form used by Postman scripts: \`(err, value)\`, called once the operation ran. */
type ResturaCookieCallback<T> = (err: Error | null, value?: T) => void;

/** A cookie written through the jar (\`key\` is accepted as an alias of \`name\`). */
interface ResturaCookieInput {
  name?: string;
  key?: string;
  value: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  expires?: string | Date;
}

/**
 * Cookie jar (rs.cookies.jar()). Runs synchronously; the optional callback is Postman's form.
 * Reaches only the current request's host unless the collection allows the whole jar
 * (Collection settings > Scripts); another host throws (or goes to the callback).
 */
interface ResturaCookieJar {
  get(url: string, name: string, callback?: ResturaCookieCallback<string | undefined>): string | undefined;
  getAll(url: string, callback?: ResturaCookieCallback<ResturaResponseCookie[]>): ResturaResponseCookie[];
  set(url: string, name: string, value: string, callback?: ResturaCookieCallback<ResturaCookieInput>): void;
  set(url: string, cookie: ResturaCookieInput, callback?: ResturaCookieCallback<ResturaCookieInput>): void;
  unset(url: string, name: string, callback?: ResturaCookieCallback<void>): void;
  clear(url: string, callback?: ResturaCookieCallback<void>): void;
}

/** Cookie access (rs.cookies). */
interface ResturaCookies {
  get(name: string): string | undefined;
  has(name: string): boolean;
  toJSON(): Array<Record<string, unknown>>;
  jar(): ResturaCookieJar;
}

/**
 * Encrypted secret vault (rs.vault). Off unless the collection allows it
 * (Collection settings > Scripts > Allow vault access); blocked calls reject.
 */
interface ResturaVault {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  unset(key: string): Promise<void>;
}

/** Runner flow control (rs.execution). */
interface ResturaExecution {
  /** Queue the named request next (null clears). */
  setNextRequest(name: string | null | undefined): void;
  /** Skip the current request. */
  skipRequest(): void;
  readonly location: {
    currentRequestName: string;
    folderPath: string[];
    collectionName: string;
  };
}

/** Iteration data row (rs.iterationData). */
interface ResturaIterationData extends Omit<ResturaVariableScope, 'get'> {
  /** The value as the data file has it: a number in a JSON file is a number here. */
  get(name: string): any;
  /** Return the whole data row as an object. */
  toObject(): Record<string, any>;
}

/** The Restura script API, exposed as both \`rs\` and \`pm\`. */
interface ResturaScriptApi {
  /**
   * Define a named test case. Assertions inside determine pass/fail. A
   * returned promise is awaited; a callback that takes \`done\` settles when
   * \`done()\` (pass) or \`done(err)\` (fail) is called.
   */
  test: {
    (
      name: string,
      fn: (() => void | Promise<void>) | ((done: (err?: unknown) => void) => void)
    ): void;
    /** List a test as skipped, without running it. */
    skip(name: string, fn?: unknown): void;
  };
  /** Begin an assertion chain on a value. */
  expect(actual: unknown): ResturaAssertion;
  /** The response (test scripts). */
  response: ResturaPmResponse;
  /** The outgoing request. */
  request: ResturaPmRequest;
  /** Metadata about the current run. */
  info: ResturaPmInfo;
  /** Active variable scope (resolves local → iteration data → env → collection → globals). */
  variables: ResturaReplaceScope;
  /** Environment variables. */
  environment: ResturaReplaceScope;
  /** Global variables. */
  globals: ResturaReplaceScope;
  /** Collection variables. */
  collectionVariables: ResturaReplaceScope;
  /** Current iteration data row (collection runner). */
  iterationData: ResturaIterationData;
  /** Cookie access. */
  cookies: ResturaCookies;
  /** Encrypted secret vault. */
  vault: ResturaVault;
  /** Runner flow control. */
  execution: ResturaExecution;
  /**
   * Send an ad-hoc HTTP request. \`header\` / \`headers\` take a map or Postman's
   * \`[{ key, value, disabled }]\` list; \`body\` takes a string, an object (sent
   * as JSON) or a Postman body (\`{ mode: 'raw' | 'urlencoded' | 'formdata' | 'graphql', ... }\`).
   * With a callback, a failure goes to the callback and the promise resolves.
   */
  sendRequest(
    input:
      | string
      | {
          url: string;
          method?: string;
          header?: Record<string, string> | Array<{ key: string; value: string; disabled?: boolean }>;
          headers?: Record<string, string> | Array<{ key: string; value: string; disabled?: boolean }>;
          body?: unknown;
        },
    callback?: (err: Error | null, response: ResturaSendResponse) => void,
  ): Promise<ResturaSendResponse>;
  /** Render a visualizer template with data. */
  visualizer: { set(template: string, data: unknown): void; clear(): void };
}

/** Top-level request data (also available as rs.request). */
interface ResturaRequestGlobal {
  url: string;
  method: string;
  headers: Record<string, string>;
  /** gRPC: outgoing metadata (editable in pre-request scripts). */
  metadata?: Record<string, string>;
  body?: unknown;
}

/** Top-level response data. */
interface ResturaResponseGlobal {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  /** Every Set-Cookie field, one entry each (headers['set-cookie'] joins them with ", "). */
  setCookies: string[];
  /** The Set-Cookie fields parsed. */
  cookies: ResturaResponseCookie[];
  /** gRPC trailing metadata. */
  trailers?: Record<string, string>;
  /** gRPC streams: every inbound message, parsed. */
  messages?: unknown[];
  body: unknown;
  /** Response time in milliseconds. */
  time: number;
  /** Response size in bytes. */
  size: number;
}

/** The Restura script API (primary alias used in templates). */
declare const rs: ResturaScriptApi;
/** The Restura script API (Postman-compatible alias). */
declare const pm: ResturaScriptApi;
/** The current request. */
declare const request: ResturaRequestGlobal;
/** The current response (test scripts only). */
declare const response: ResturaResponseGlobal;
/** Environment variables. */
declare const environment: ResturaVariableScope;
/** Global variables. */
declare const globals: ResturaVariableScope;

/** Legacy pre-\`pm\` Postman API — prefer \`pm.*\` / \`rs.*\` in new scripts. */
interface ResturaLegacyPostmanApi {
  setEnvironmentVariable(key: string, value: string): void;
  getEnvironmentVariable(key: string): string | undefined;
  clearEnvironmentVariable(key: string): void;
  setGlobalVariable(key: string, value: string): void;
  getGlobalVariable(key: string): string | undefined;
  clearGlobalVariable(key: string): void;
  setNextRequest(name: string | null | undefined): void;
  getResponseHeader(name: string): string | undefined;
}
/** Legacy Postman API alias (predates \`pm.*\`). */
declare const postman: ResturaLegacyPostmanApi;
/** Legacy \`tests["label"] = true/false\` object-literal test style. */
declare const tests: Record<string, boolean>;
/** Legacy response globals: prefer \`pm.response\`. */
declare let responseCode: { code: number; name: string; detail: string };
declare let responseBody: string;
declare let responseTime: number;
declare let responseHeaders: Record<string, string>;
declare function setTimeout(callback: (...args: any[]) => void, ms?: number, ...args: any[]): number;
declare function setInterval(callback: (...args: any[]) => void, ms?: number, ...args: any[]): number;
declare function clearTimeout(id?: number): void;
declare function clearInterval(id?: number): void;
`;

let registered = false;

interface JsLanguageDefaults {
  addExtraLib(content: string, filePath?: string): { dispose(): void };
}

/**
 * Registers the script API type definitions with Monaco's JS language service.
 * Idempotent — Monaco is a singleton, so the extra lib is added at most once.
 *
 * The curated Monaco ESM build (see monaco-setup.ts) trims the full barrel, so
 * `monaco.languages.typescript` is NEVER assigned — that only happens in
 * `editor.main.js`. The `javascriptDefaults` we need is a named export of the
 * typescript contribution module instead. The local lazy wrapper imports that
 * module statically, avoiding Vite's dynamic deep-package resolution issue
 * while keeping Monaco out of the eager ScriptsEditor chunk.
 */
export async function registerScriptIntellisense(): Promise<void> {
  if (registered) return;
  registered = true;
  const mod = (await import('./monacoScriptApi')) as {
    javascriptDefaults: JsLanguageDefaults;
  };
  mod.javascriptDefaults.addExtraLib(SCRIPT_API_DTS, 'ts:restura-scripts.d.ts');
}
