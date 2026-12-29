/** What running a `.http` file adds to a Collection run: which requests, and their variables. */
import {
  type HttpFileIssue,
  type HttpFilePlan,
  type HttpFileResponse,
  type HttpFileSend,
  httpFileHelperValue,
  httpFileOverridden,
  httpFileUses,
  type ReadHttpFileEnvironment,
  resolveHttpFileSend,
} from '@shared/collections/http-file';
import { stripControl } from '@shared/protocol/mcp-conformance-text';
import type { LoadedRequest } from './collectionLoader.js';
import type { ExecuteOutcome } from './executors/types.js';
import { applyFilters, type FilterOptions } from './filter.js';
import type { LoadedHttpFile } from './httpFileCollection.js';
import { readMachineValue } from './httpFileDisk.js';
import { isNoAnswer } from './scriptRunner.js';

/** Flags that only a `.http` file takes. */
export interface HttpFileRunOptions {
  /** `--line`: the requests that contain these lines. */
  lines?: readonly number[];
  /** `--allow-env`: names the file may read from the machine or from `.env`. */
  allowEnv?: readonly string[];
  /** Names the environment file sets to something that can't be used, and why. */
  unusable?: Readonly<Record<string, string>>;
  /** Told every value read from the machine, to keep it out of reports. */
  onSecret?: (value: string) => void;
  /** Takes the secrets out of what goes to stderr. */
  mask?: (text: string) => string;
}

export interface HttpFileReportEntry {
  line: number;
  /** Name of the request; absent for what belongs to the whole file. */
  request?: string;
  effect: HttpFileIssue['effect'];
  kind: string;
  message: string;
}

type Values = Readonly<Record<string, string>>;

const hostOf = (url: string | undefined): string | undefined =>
  url !== undefined && URL.canParse(url) ? new URL(url).hostname : undefined;

/** For a collection of another format. */
export function refuseHttpFileOptions(options: HttpFileRunOptions = {}): void {
  if (options.lines?.length) {
    throw new Error('--line chooses requests of a .http file; use --include for a collection.');
  }
  if (options.allowEnv?.length) throw new Error('--allow-env is for .http files.');
  for (const reason of Object.values(options.unusable ?? {})) {
    process.stderr.write(`[restura] WARNING: ${reason}\n`);
  }
}

export class HttpFileRun {
  readonly entries: HttpFileReportEntry[] = [];
  /** What `select` chose, and the values known before the run. */
  private selection: {
    known: Values;
    /** `mayBeSet`: a script runs before it is sent, and can set its variables. */
    plans: { plan: HttpFilePlan; mayBeSet: boolean }[];
  } = { known: {}, plans: [] };
  private readonly plans: ReadonlyMap<string, HttpFilePlan>;
  private readonly responses = new Map<string, HttpFileResponse>();
  /** Hosts that set a cookie in this iteration. */
  private readonly cookieHosts = new Set<string>();
  private readonly file: LoadedHttpFile;
  private readonly options: HttpFileRunOptions;
  private readonly globals: Values;

  /** `globals`: from `--globals`. The file's own variables beat them. */
  constructor(file: LoadedHttpFile, options: HttpFileRunOptions, globals: Values) {
    this.file = file;
    this.options = options;
    this.globals = globals;
    this.plans = new Map(file.plans.map((plan) => [plan.id, plan]));
    for (const issue of file.issues) this.add(issue);
  }

  /**
   * `--line` and `--include` choose, `--exclude` removes, and then what the chosen ones
   * read from is added, so that it runs first.
   */
  select(requests: readonly LoadedRequest[], filter: FilterOptions, known: Values) {
    const lines = this.options.lines ?? [];
    const planOf = (item: LoadedRequest) => this.plans.get(item.request.id);
    const atLine = (line: number) => (item: LoadedRequest) => {
      const range = planOf(item)?.lines;
      return range !== undefined && range.start <= line && line <= range.end;
    };
    for (const line of lines) {
      if (!requests.some(atLine(line))) throw new Error(`--line ${line}: no request is there`);
    }
    const { include, ...rest } = filter;
    const all = applyFilters([...requests], rest);
    const included =
      include || lines.length === 0 ? applyFilters(all, include ? { include } : {}) : [];
    const chosen = new Set(
      all.filter((item) => included.includes(item) || lines.some((line) => atLine(line)(item)))
    );
    const blocked = new Map<LoadedRequest, string>();
    // From the end: a request only reads from ones above it.
    for (const item of [...requests].reverse()) {
      // One that won't be sent reads nothing, so nothing is sent for it.
      if (!chosen.has(item) || item.blocked !== undefined) continue;
      const plan = planOf(item);
      const uses = plan && httpFileUses(plan, known);
      if (!plan || !uses) continue;
      const sources: LoadedRequest[] = [];
      for (const { source, token } of plan.needs) {
        if (!uses.has(token)) continue;
        const wanted = requests.find((other) => other.request.id === source.id);
        if (wanted && all.includes(wanted)) sources.push(wanted);
        else {
          const message = `it needs a response from ${source.name}, left out here`;
          this.add(
            { effect: 'blocks', kind: 'left-out', line: plan.lines.request, message },
            plan.name
          );
          blocked.set(item, `not sent: ${message}`);
        }
      }
      if (!blocked.has(item)) for (const source of sources) chosen.add(source);
    }
    const selected = requests.filter((item) => chosen.has(item));
    let scripted = false;
    this.selection = { known, plans: [] };
    for (const item of selected) {
      const { preRequestScript, testScript } = item.request;
      const plan = item.blocked || blocked.has(item) ? undefined : planOf(item);
      if (!plan) continue;
      // Its own test script runs too late to set anything for it.
      scripted ||= Boolean(preRequestScript);
      this.selection.plans.push({ plan, mayBeSet: scripted });
      scripted ||= Boolean(testScript);
    }
    return selected.map((item) => {
      const plan = planOf(item);
      if (plan) this.report(plan, known);
      const reason = item.blocked ?? blocked.get(item);
      return reason === undefined ? item : { ...item, blocked: reason };
    });
  }

  /** Values come from this iteration only: never the token of the one before. */
  beginIteration(): void {
    this.responses.clear();
    this.cookieHosts.clear();
  }

  /** Every variable of the send, `known` (environment, data row, scripts) on top. */
  variables(item: LoadedRequest, known: Values, made: Map<string, string>): HttpFileSend {
    const plan = this.plans.get(item.request.id);
    if (!plan) return { vars: { ...known }, refusals: [], warnings: [] };
    return resolveHttpFileSend(plan, {
      known,
      made,
      forScript: Boolean(item.request.preRequestScript || item.request.testScript),
      fallback: this.globals,
      response: (id) => this.responses.get(id),
      readEnvironment: this.readEnvironment,
      ...(this.options.unusable ? { unusable: this.options.unusable } : {}),
    });
  }

  /** Called once the variables are final, so that a script had its chance to set them. */
  noteWarnings(item: LoadedRequest, { warnings }: HttpFileSend): void {
    const plan = this.plans.get(item.request.id);
    for (const { kind, message } of warnings) this.note(plan, kind, message);
  }

  noteRefusal(item: LoadedRequest, { refusal }: HttpFileSend): void {
    const plan = this.plans.get(item.request.id);
    if (!plan || refusal === undefined) return;
    const message = refusal.replace(/^not sent: /, '');
    this.add({ effect: 'blocks', kind: 'value', line: plan.lines.request, message }, plan.name);
  }

  readonly helper = (name: string): string | undefined =>
    httpFileHelperValue(name, this.readEnvironment);

  /** Keeps the answer for later requests, and lets a wanted 3xx pass. */
  settle(item: LoadedRequest, outcome: ExecuteOutcome): ExecuteOutcome {
    if (item.type !== 'http') return outcome;
    const { id, settings } = item.request;
    if (outcome.errorMessage !== undefined && isNoAnswer(outcome)) {
      this.responses.delete(id);
      return outcome;
    }
    this.responses.set(id, {
      status: outcome.status,
      headers: outcome.responseHeaders ?? {},
      body: outcome.responseBody ?? '',
      ...(outcome.responseBodyEncoding === 'base64' ? { binary: true } : {}),
    });
    const host = hostOf(outcome.sentUrl);
    if (host !== undefined) {
      if (this.cookieHosts.has(host) && !settings?.disableCookieJar) {
        const message = `an earlier answer from ${host} set a cookie, which the CLI does not send back`;
        this.note(this.plans.get(id), 'cookie-not-sent', message);
      }
      if (outcome.setCookies?.length) this.cookieHosts.add(host);
    }
    const redirect = outcome.status >= 300 && outcome.status < 400;
    return redirect && settings?.followRedirects === false ? { ...outcome, passed: true } : outcome;
  }

  /** For stderr, by line. Blocks are in the results already. */
  notes(): string {
    return this.lines(this.entries.filter((entry) => entry.effect === 'note'));
  }

  /** What stops or changes a send, as far as the values known before the run tell. */
  private foresee(): HttpFileReportEntry[] {
    const { plans, known } = this.selection;
    return plans.flatMap(({ plan, mayBeSet }) => {
      const { refusals, warnings } = resolveHttpFileSend(plan, {
        known,
        fallback: this.globals,
        readEnvironment: this.readEnvironment,
        mayBeSet,
        ...(this.options.unusable ? { unusable: this.options.unusable } : {}),
      });
      const at = { line: plan.lines.request, request: plan.name };
      return [
        ...refusals.map((message) => ({
          ...at,
          effect: 'blocks' as const,
          kind: 'value',
          message,
        })),
        ...warnings.map((warning) => ({ ...at, effect: 'note' as const, ...warning })),
      ].filter(({ message }) => !this.entries.some((entry) => entry.message === message));
    });
  }

  /** `--strict-import`: what stops the run, or nothing. */
  strictRefusal(): { list: string; message: string } | undefined {
    const entries = [...this.entries, ...this.foresee()];
    if (entries.length === 0) return undefined;
    const noun = entries.length === 1 ? '1 thing' : `${entries.length} things`;
    return {
      list: this.lines(entries),
      message: `--strict-import: the file has ${noun} that Restura does not follow; refusing to run.`,
    };
  }

  private lines(entries: readonly HttpFileReportEntry[]): string {
    const text = [...entries]
      .sort((a, b) => a.line - b.line)
      .map(
        (e) =>
          `${e.effect === 'note' ? 'note' : 'blocked'}: line ${e.line}: ${stripControl(e.message)}\n`
      )
      .join('');
    return this.options.mask?.(text) ?? text;
  }

  private report(plan: HttpFilePlan, known: Values): void {
    const used = [...httpFileUses(plan, known)].flatMap(
      (name) => plan.variables.get(name, plan.lines.request) ?? []
    );
    const overridden = httpFileOverridden(plan, known);
    for (const issue of plan.issues) {
      // A value from elsewhere avoids what the variable would have brought in.
      const at = used.find(({ line }) => line === issue.line);
      if (!issue.viaVariable || (at && !overridden.includes(at))) this.add(issue, plan.name);
    }
    for (const { name, line } of overridden) {
      this.add({
        effect: 'note',
        kind: 'variable-overridden',
        line,
        message: `@${name} is not used: the environment or a flag sets it`,
      });
    }
  }

  private note(plan: HttpFilePlan | undefined, kind: string, message: string): void {
    if (plan) this.add({ effect: 'note', kind, line: plan.lines.request, message }, plan.name);
  }

  private add({ line, effect, kind, message }: HttpFileIssue, request?: string): void {
    if (this.entries.some((e) => e.line === line && e.message === message)) return;
    this.entries.push({ line, ...(request ? { request } : {}), effect, kind, message });
  }

  private readonly readEnvironment: ReadHttpFileEnvironment = (read) => {
    const { name } = read;
    if (!this.options.allowEnv?.includes(name)) {
      const from = read.source === 'process' ? "this machine's environment" : '.env';
      return { refusal: `the file reads ${name} from ${from}; allow it with --allow-env ${name}` };
    }
    const answer = readMachineValue(read, this.file.folder);
    if ('value' in answer) this.options.onSecret?.(answer.value);
    return answer;
  };
}
