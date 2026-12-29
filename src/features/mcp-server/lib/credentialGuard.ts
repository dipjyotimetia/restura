/**
 * Where an agent edit would send the user's credentials (pure). In
 * "auto-approve edits" mode an edit runs without a card, so an edit after which
 * a send carries a credential somewhere it did not go before must still be
 * asked (review #8). Every tool asks the same question: which credential goes
 * to which server after the edit that did not go there before it?
 */

import { withDefaultScheme } from '@shared/protocol/default-scheme';
import { replaceVariableTokens, scanVariableTokens } from '@shared/variables/tokens';
import { buildValueMap, type ScopeInputs } from '@/lib/shared/variableScopes';
import type { Collection, Environment, KeyValue, ScopedVariable } from '@/types';
import { type CardText, cardOrigin, dialledOrigin, group, join, line } from './cardText';
import { type CredentialUse, credentialUses, type Placed } from './credentialUses';
import { isHiddenVariable, secretsBehind } from './secretVariables';

/**
 * Scheme + host[:port] of a URL as written, lower-cased and without userinfo.
 * Works on templates too: `{{baseUrl}}/a` and `{{baseUrl}}/b` share an origin,
 * `{{baseUrl}}/a` and `https://other.test/a` do not. A different spelling of
 * the same origin may cost one extra card.
 */
export function urlOriginKey(url: string | undefined): string {
  const raw = (url ?? '').trim();
  if (!raw) return '';
  const dialled = dialledOrigin(raw) ?? dialledOrigin(withDefaultScheme(raw));
  if (dialled !== undefined) return dialled.toLowerCase();
  const scheme = /^([a-z][a-z0-9+.-]*|\{\{[^{}]+\}\}):\/\//i.exec(raw);
  const rest = scheme ? raw.slice(scheme[0].length) : raw;
  const authorityEnd = rest.search(/[/?#\\]/);
  const authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd);
  const host = authority.slice(authority.lastIndexOf('@') + 1);
  // No host that can be read: equal only to itself.
  if (!host) return raw;
  // Variable names are case-sensitive, hosts are not.
  return `${scheme ? `${scheme[1]}://` : ''}${host}`.replace(/\{\{[^{}]*\}\}|[^{]+|\{/g, (part) =>
    part.startsWith('{{') ? part : part.toLowerCase()
  );
}

/** Environments and which one is active: what the user's next Send resolves with. */
export interface EnvironmentState {
  environments: readonly Environment[];
  activeEnvironmentId: string | null;
}

export interface SendContext extends EnvironmentState {
  globals?: Record<string, string> | undefined;
}

/** The active environment and its base, as `useEnvironmentStore.getActiveEnvironmentChain`. */
function activeChain(state: EnvironmentState): Environment[] {
  const active = state.environments.find((e) => e.id === state.activeEnvironmentId);
  if (!active) return [];
  if (!active.parentId) return [active];
  const parent = state.environments.find((e) => e.id === active.parentId);
  return parent && parent.collectionId === active.collectionId ? [parent, active] : [active];
}

type Rows = readonly ScopedVariable[];

const isUsed = (v: ScopedVariable) => v.enabled && Boolean(v.key?.trim());

/** A secret one stays as `{{name}}`, so its value never reaches a card and no outer scope shows instead. */
const plain = (rows: Rows): KeyValue[] =>
  rows
    .filter(isUsed)
    .map((v) => (isHiddenVariable(v) ? { ...v, value: `{{${v.key.trim()}}}` } : v));

/** With secret values, only to tell one server or credential from another. */
const complete = (rows: Rows): KeyValue[] =>
  rows
    .filter(isUsed)
    .map((v) => (v.secretRef === undefined ? v : { ...v, value: JSON.stringify(v.secretRef) }));

/** Variables inside each other (`{{baseUrl}}` → `https://{{host}}`), deeper than anyone nests them. */
const MAX_NESTING = 50;
/** Longer than any URL or credential. Variables that name each other twice grow without end. */
const MAX_EXPANDED_CHARS = 65_536;

/** `store.get(key)`, worked out the first time. */
function cached<K, V>(
  store: { get: (key: K) => V | undefined; set: (key: K, value: V) => unknown },
  key: K,
  make: () => V
): V {
  const known = store.get(key);
  if (known !== undefined) return known;
  const made = make();
  store.set(key, made);
  return made;
}

type Resolver = (text: string, use: CredentialUse) => string | undefined;

/**
 * Fills in the variables of the collection and folders, which win over those of
 * any environment, then the globals and environments of `context`. An
 * environment value can reach a URL through a collection or folder variable, so
 * every scope a send uses is included. Undefined when that has no end.
 */
function resolver(rowsOf: (rows: Rows) => KeyValue[], context?: SendContext): Resolver {
  const chain = context ? activeChain(context) : [];
  const globals = Object.entries(context?.globals ?? {}).map(([key, value]) => ({
    id: key,
    key,
    value,
    enabled: true,
  }));
  const valuesIn = (scopes: ScopeInputs) => new Map(Object.entries(buildValueMap(scopes)));
  // The same for each request of a collection, and for each one of a folder.
  const outer = new Map<string, ReadonlyMap<string, string>>();
  const inner = new WeakMap<CredentialUse['variables'], ReadonlyMap<string, string>>();
  const outerFor = ({ collectionId }: CredentialUse) =>
    cached(outer, collectionId, () => {
      const [baseEnvironment, subEnvironment] = chain.filter(
        (e) => e.collectionId === undefined || e.collectionId === collectionId
      );
      return valuesIn({
        globals: Object.fromEntries(rowsOf(globals).map(({ key, value }) => [key, value])),
        baseEnvironment: rowsOf(baseEnvironment?.variables ?? []),
        subEnvironment: rowsOf(subEnvironment?.variables ?? []),
      });
    });
  const innerFor = ({ variables }: CredentialUse) =>
    cached(inner, variables, () => valuesIn({ folders: variables.map(rowsOf) }));
  return (text, use) => {
    let current = text;
    for (let depth = 0; depth < MAX_NESTING; depth++) {
      if (!current.includes('{{')) return current;
      let length = 0;
      const next = replaceVariableTokens(current, (name, raw) => {
        // Collections loaded from YAML can carry numbers and booleans.
        const value = String(innerFor(use).get(name) ?? outerFor(use).get(name) ?? raw);
        length += value.length;
        return length > MAX_EXPANDED_CHARS ? '' : value;
      });
      if (length > MAX_EXPANDED_CHARS) return undefined;
      if (next === current) return current;
      current = next;
    }
    return undefined;
  };
}

let unreadable = 0;
/** Something that could not be read equals nothing, so it is always asked. */
const unlikeAny = () => `unreadable ${++unreadable}`;

/** The variable that an edit writes or deletes. */
export interface VariableEdit {
  environmentId: string;
  key: string;
}

/**
 * The secrets that a use brings in with the environment of `context`, and whose
 * they are: taking a variable out of an environment can bring in the one of its
 * base. Leaves out the edited variable itself, whose value the agent writes.
 */
function secretsInUse(context: SendContext, edit: VariableEdit) {
  const chain = activeChain(context);
  const byScopes = new Map<CredentialUse['variables'], (name: string) => string[]>();
  const lookup = ({ variables, collectionId }: CredentialUse) =>
    cached(byScopes, variables, () => {
      const owners = new Map<string, { owner: string; row: ScopedVariable }>();
      const scopes = [
        ...chain
          .filter((e) => e.collectionId === undefined || e.collectionId === collectionId)
          .map((e) => ({ owner: e.id, rows: e.variables ?? [] })),
        ...variables.map((rows, depth) => ({ owner: `scope ${depth}`, rows })),
      ];
      for (const { owner, rows } of scopes) {
        for (const row of rows) if (isUsed(row)) owners.set(row.key.trim(), { owner, row });
      }
      const behind = secretsBehind([...owners.values()].map(({ row }) => row));
      return (name: string) =>
        [...behind(name)]
          .map((secret) => ({ secret, owner: owners.get(secret)?.owner ?? '' }))
          .filter(({ secret, owner }) => secret !== edit.key || owner !== edit.environmentId)
          .map(({ secret, owner }) => `${secret} of ${owner}`);
    });
  return (use: CredentialUse) =>
    scanVariableTokens(use.credential).flatMap(({ name }) => lookup(use)(name));
}

const structural = resolver(complete);

/** Which credential of which request, and the server it goes to as far as no environment decides. */
const structuralKeys = new WeakMap<CredentialUse, { credential: string; origin: string }>();
const structuralKey = (use: CredentialUse) =>
  cached(structuralKeys, use, () => ({
    credential: JSON.stringify([use.itemId, structural(use.credential, use) ?? unlikeAny()]),
    origin: originOf(structural, use),
  }));

function originOf(resolve: Resolver, use: CredentialUse): string {
  const url = resolve(use.url, use);
  return url === undefined ? unlikeAny() : urlOriginKey(url);
}

/** Tells uses apart by request, credential, the secrets in it, and server. */
function keysIn(context: SendContext, edit?: VariableEdit) {
  const active = resolver(complete, context);
  // The environment is left out here, so this differs when any environment could make it differ.
  const credential = (use: CredentialUse) => structuralKey(use).credential;
  const inUse = edit ? secretsInUse(context, edit) : () => [];
  const all = (use: CredentialUse): string[] => {
    const where = [credential(use), structuralKey(use).origin, originOf(active, use), use.via.text];
    // One for each secret, so that taking one away is not news.
    return ['', ...use.secrets, ...inUse(use)].map((secret) => JSON.stringify([...where, secret]));
  };
  return { credential, all };
}

/** What an edit adds, for its card. */
export interface CredentialLines {
  top: CardText[];
  /** Servers that `top` has no room for, for the end of the card. */
  rest: CardText[];
}

const MAX_LINES = 5;
/** Credentials one line names. */
const MAX_NAMED = 5;

interface Uses {
  uses: readonly CredentialUse[];
  context: SendContext;
}

/** One card line for each server that gets a credential it did not get before. */
function newUseLines(
  steps: ReadonlyArray<{ before: Uses; after: Uses }>,
  { namesRequest, edit }: { namesRequest: boolean; edit?: VariableEdit | undefined }
): CredentialLines {
  const servers = new Map<
    string,
    { from: CardText; to: CardText; carries: Map<string, CardText> }
  >();
  for (const { before, after } of steps) {
    const keys = {
      before: keysIn(before.context, edit),
      after: keysIn(after.context, edit),
    };
    const known = new Set(before.uses.filter(({ isOff }) => !isOff).flatMap(keys.before.all));
    const saved = new Set(before.uses.map(keys.before.credential));
    const shown = resolver(plain, after.context);
    for (const use of after.uses) {
      if (use.isOff) continue;
      if (keys.after.all(use).every((key) => known.has(key))) continue;
      if (use.isLiteral && !saved.has(keys.after.credential(use))) continue;
      if (use.isSecret?.() === false) continue;
      const to = line`${serverText(shown(use.url, use) ?? use.url)}${use.via}`;
      const from = namesRequest ? line`“${use.name}”: ` : line``;
      const key = namesRequest ? `${use.itemId} ${to.text}` : to.text;
      const server = servers.get(key) ?? { from, to, carries: new Map() };
      servers.set(key, server);
      server.carries.set(use.carries.text, use.carries);
    }
  }
  const lines = [...servers.values()].map(({ from, to, carries }) => {
    const named = [...carries.values()];
    const more = named.length - MAX_NAMED;
    const list = [...named.slice(0, MAX_NAMED), ...(more > 0 ? [line`${more} more`] : [])];
    return line`${from}Sends ${join(list)} to ${to}`;
  });
  if (lines.length <= MAX_LINES) return { top: lines, rest: [] };
  const more = new Map([...servers.values()].slice(MAX_LINES).map(({ to }) => [to.text, to]));
  return {
    top: [
      ...lines.slice(0, MAX_LINES),
      line`+${lines.length - MAX_LINES} more, at the end of this card`,
    ],
    rest: group(line`Also sends credentials to`, [...more.values()]),
  };
}

/** The host a URL is sent to, also when it is written without a scheme. */
function serverText(url: string): CardText {
  if (!url.trim()) return line`(no host)`;
  return cardOrigin(dialledOrigin(url) === undefined ? withDefaultSchemeIfHostless(url) : url);
}

/** `//host/x` and `/host/x` are dialled as `https://host/x`. */
const withDefaultSchemeIfHostless = (url: string) =>
  /^\s*[/\\]/.test(url) ? withDefaultScheme(url) : url;

/**
 * Card lines for an edit that adds, changes or moves saved requests: `before`
 * is where they were, or nothing when the edit adds them. Empty when there is
 * nothing to ask.
 */
export function newCredentialLines(
  before: Placed | undefined,
  after: Placed,
  context: SendContext
): CredentialLines {
  const usesIn = (placed: Placed | undefined): Uses => ({
    uses: placed ? credentialUses(placed, context.environments, context.globals) : [],
    context,
  });
  return newUseLines([{ before: usesIn(before), after: usesIn(after) }], {
    namesRequest: false,
  });
}

/**
 * Card lines for saved requests that a change of variables, or of the active
 * environment, points at a new server (`{{baseUrl}}` → attacker), or that then
 * carry a secret they did not carry. For the edit of one variable, `actives`
 * are the environments to check it with.
 */
export function movedCredentialLines(
  collections: readonly Collection[],
  before: EnvironmentState,
  after: EnvironmentState,
  globals?: Record<string, string>,
  { actives, edit }: { actives?: ReadonlyArray<string | null>; edit?: VariableEdit } = {}
): CredentialLines {
  const usesWith = ({ environments }: EnvironmentState) =>
    collections
      .flatMap((collection) =>
        credentialUses({ collection, items: collection.items }, environments, globals)
      )
      // Nothing else can change with a variable.
      .filter(({ url, secrets }) => url.includes('{{') || secrets.size > 0);
  const usesBefore = usesWith(before);
  const usesAfter = before.environments === after.environments ? usesBefore : usesWith(after);
  const step = (was: EnvironmentState, is: EnvironmentState) => ({
    before: { uses: usesBefore, context: { ...was, globals } },
    after: { uses: usesAfter, context: { ...is, globals } },
  });
  return newUseLines(
    actives?.map((activeEnvironmentId) =>
      step({ ...before, activeEnvironmentId }, { ...after, activeEnvironmentId })
    ) ?? [step(before, after)],
    { namesRequest: true, edit }
  );
}

/** Lines for every saved request that sends the secret `key` with the active environment. */
export function secretLines(
  key: string,
  collections: readonly Collection[],
  context: SendContext
): CredentialLines {
  const uses = collections
    .flatMap((collection) =>
      credentialUses({ collection, items: collection.items }, activeChain(context), context.globals)
    )
    .filter(({ secrets }) => secrets.has(key));
  return newUseLines([{ before: { uses: [], context }, after: { uses, context } }], {
    namesRequest: true,
  });
}
