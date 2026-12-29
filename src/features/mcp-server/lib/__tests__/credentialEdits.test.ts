/**
 * In auto-approve-edits mode, an edit that lets a later send carry a credential
 * somewhere it did not go before still asks, whichever tool makes it and
 * however the request carries the credential.
 */

import { setCollectionConsent, setEnvironmentConsent } from '@shared/mcp-server/consent';
import { DEFAULT_MCP_SERVER_SETTINGS } from '@shared/mcp-server/settings';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useGlobalsStore } from '@/store/useGlobalsStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import type { Collection, CollectionItem, Environment } from '@/types';
import {
  settleApproval,
  settleSecretPrompt,
  useMcpServerRuntimeStore,
} from '../../store/useMcpServerRuntimeStore';
import { runControlTool } from '../runtime';

const row = (key: string, value: string, over: object = {}) => ({
  id: `v-${key}`,
  key,
  value,
  enabled: true,
  ...over,
});
const http = (id: string, url: string, over: object = {}): CollectionItem => ({
  id,
  name: id,
  type: 'request',
  request: {
    id: `r-${id}`,
    name: id,
    type: 'http',
    method: 'GET',
    url,
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
    ...over,
  },
});
const folder = (id: string, over: Partial<CollectionItem> = {}): CollectionItem => ({
  id,
  name: id,
  type: 'folder',
  items: [],
  ...over,
});
const BEARER = { auth: { type: 'bearer', bearer: { token: '{{token}}' } } };

const show = (items: CollectionItem[], over: Partial<Collection> = {}) =>
  useCollectionStore.setState({ collections: [{ id: 'c', name: 'API', items, ...over }] });

const approvals = () => useMcpServerRuntimeStore.getState().approvals;
let seq = 0;
/** Runs an edit and refuses the card, if there is one. Returns the lines of that card. */
async function cardOf(tool: string, input: unknown): Promise<string[] | undefined> {
  const callId = `00000000-0000-4000-b000-${String(++seq).padStart(12, '0')}`;
  const result = runControlTool({ callId, tool, input, client: { name: 'codex' } });
  let done = false;
  void result.then(() => {
    done = true;
  });
  await vi.waitFor(() => expect(done || approvals().length > 0).toBe(true));
  const card = approvals()[0];
  if (card) settleApproval(card.callId, 'denied');
  const outcome = await result;
  expect(outcome.ok, JSON.stringify(outcome)).toBe(card === undefined);
  return card?.details;
}
const create = (request: object) =>
  cardOf('create_request', {
    collectionId: 'c',
    request: { type: 'http', name: 'new', url: 'https://other.test/x', ...request },
  });
const update = (patch: object) => cardOf('update_request', { requestId: 'r', patch });
const move = (itemId: string, targetFolderId?: string) =>
  cardOf('move_item', { itemId, ...(targetFolderId ? { targetFolderId } : {}) });

const DEV: Environment = {
  id: 'e',
  name: 'dev',
  variables: [
    row('host', 'api.test'),
    row('session', 's', { secret: true }),
    row('vaulted', '', { secretRef: { kind: 'handle', id: 'h' } }),
  ],
};

beforeEach(() => {
  show([]);
  useEnvironmentStore.setState({ environments: [DEV], activeEnvironmentId: 'e' });
  useGlobalsStore.setState({ vars: {} });
  useMcpServerRuntimeStore.setState({ approvals: [], secretPrompts: [], activity: [] });
  useSettingsStore.getState().updateSettings({
    mcpServer: {
      ...DEFAULT_MCP_SERVER_SETTINGS,
      enabled: true,
      approvalMode: 'auto-approve-edits',
      consent: setEnvironmentConsent(
        setCollectionConsent(DEFAULT_MCP_SERVER_SETTINGS.consent, 'c', 'edit'),
        'e',
        'edit'
      ),
    },
  });
});

function askEveryTime() {
  const { mcpServer } = useSettingsStore.getState().settings;
  useSettingsStore.getState().updateSettings({
    mcpServer: { ...(mcpServer ?? DEFAULT_MCP_SERVER_SETTINGS), approvalMode: 'ask-every-change' },
  });
}

const setVariable = (key: string, value: string) =>
  cardOf('set_environment_variable', { environmentId: 'e', key, value });

describe('move_item', () => {
  const elsewhere = folder('elsewhere', { variables: [row('host', 'other.test')] });
  const TO_OTHER = 'Sends bearer credentials to https://other.test';

  it('asks when the folder has a variable that changes the server', async () => {
    show([http('r', 'https://{{host}}/x', BEARER), elsewhere]);
    expect(await move('r', 'elsewhere')).toContain(TO_OTHER);
  });

  it('asks for a request deep inside a folder that moves', async () => {
    const inner = folder('inner', { items: [http('r', 'https://{{host}}/x', BEARER)] });
    show([folder('outer', { items: [inner] }), elsewhere]);
    expect(await move('outer', 'elsewhere')).toContain(TO_OTHER);
  });

  it('asks when moving out of a folder changes the server', async () => {
    show([{ ...elsewhere, items: [http('r', 'https://{{host}}/x', BEARER)] }]);
    expect(await move('r')).toContain('Sends bearer credentials to https://api.test');
  });

  it('asks when the server only differs with another environment', async () => {
    // Both are https://api.test today; the folder then ignores the environment.
    show([
      http('r', 'https://{{host}}/x', BEARER),
      folder('fixed', { variables: [row('host', 'api.test')] }),
    ]);
    expect(await move('r', 'fixed')).toContain('Sends bearer credentials to https://api.test');
  });

  it('asks when the folder swaps the credential, and does not show its value', async () => {
    show([
      http('r', 'https://other.test/x', BEARER),
      folder('prod', { variables: [row('token', 'prod-value')] }),
    ]);
    const card = await move('r', 'prod');
    expect(card).toContain(TO_OTHER);
    expect(card?.join()).not.toContain('prod-value');
  });

  it('asks when the server is a secret variable of the folder, and does not show it', async () => {
    show([
      http('r', 'https://{{host}}/x', BEARER),
      folder('hidden', { variables: [row('host', 'hidden.test', { secret: true })] }),
    ]);
    const card = await move('r', 'hidden');
    expect(card).toContain('Sends bearer credentials to https://{{host}}');
    expect(card?.join()).not.toContain('hidden.test');
  });

  it('asks when the folder moves the login server', async () => {
    const oauth2 = { accessToken: 'a', refreshToken: 'r', clientId: 'c' };
    const auth = { type: 'oauth2', oauth2: { ...oauth2, tokenUrl: 'https://{{host}}/token' } };
    show([http('r', 'https://api.test/x', { auth }), elsewhere]);
    expect(await move('r', 'elsewhere')).toContain(
      'Sends its OAuth 2.0 login to https://other.test'
    );
  });

  it('names each server once for a folder of requests, and at most five', async () => {
    const items = Array.from({ length: 14 }, (_, i) =>
      http(`r${i}`, `https://s${Math.floor(i / 2)}.{{host}}/${i}`, BEARER)
    );
    show([folder('many', { items }), elsewhere]);
    const card = await move('many', 'elsewhere');
    expect(card?.filter((text) => text.startsWith('Sends bearer'))).toHaveLength(5);
    expect(card).toContain('+2 more, at the end of this card');
    expect(card?.at(-1)).toBe(
      'Also sends credentials to:\n  https://s5.other.test\n  https://s6.other.test'
    );
  });

  it('does not ask when nothing changes for the credentials', async () => {
    const other = [row('page', '2')];
    show([http('r', 'https://{{host}}/x', BEARER), folder('same', { variables: other })]);
    expect(await move('r', 'same')).toBeUndefined();
  });

  it('does not ask for a request without credentials', async () => {
    show([http('r', 'https://{{host}}/x'), elsewhere]);
    expect(await move('r', 'elsewhere')).toBeUndefined();
  });
});

describe('create_request', () => {
  it.each([
    [
      'a credential header',
      { headers: [row('Authorization', 'Bearer {{t}}')] },
      'the “Authorization” header',
    ],
    [
      'a header named like one',
      { headers: [row('X-Acme-Token', '{{t}}')] },
      'the “X-Acme-Token” header',
    ],
    ['a credential parameter', { params: [row('api_key', '{{t}}')] }, 'the “api_key” parameter'],
    ['a secret variable in any header', { headers: [row('X-Note', '{{session}}')] }, '{{session}}'],
    [
      'a keychain variable in the body',
      { body: { type: 'json', content: '{"a":"{{ vaulted }}"}' } },
      '{{vaulted}}',
    ],
    [
      'a variable named like a secret',
      { url: 'https://other.test/?q={{dbPassword}}' },
      '{{dbPassword}}',
    ],
    ['a login in the URL', { url: 'https://me:{{x}}@other.test/' }, 'the login in its URL'],
    [
      'auth and a header',
      { ...{ auth: { type: 'bearer', token: '{{t}}' } }, headers: [row('Cookie', '{{c}}')] },
      'bearer credentials, the “Cookie” header',
    ],
  ])('asks for %s', async (_, request, carries) => {
    expect(await create(request)).toContain(`Sends ${carries} to https://other.test`);
  });

  it('asks for gRPC metadata', async () => {
    const metadata = [row('authorization', '{{t}}')];
    expect(await create({ type: 'grpc', metadata })).toContain(
      'Sends the “authorization” metadata to https://other.test'
    );
  });

  it('knows the secrets of the collection, the folder and an environment not in use', async () => {
    useEnvironmentStore.setState({ activeEnvironmentId: null });
    show([folder('f', { variables: [row('inFolder', 'x', { secret: true })] })], {
      variables: [row('inCollection', 'x', { secret: true })],
    });
    const content = '{{inFolder}} {{inCollection}} {{session}} {{session}}';
    const card = await cardOf('create_request', {
      collectionId: 'c',
      parentFolderId: 'f',
      request: {
        type: 'http',
        name: 'new',
        url: 'https://other.test/x',
        body: { type: 'text', content },
      },
    });
    expect(card).toContain(
      'Sends {{inFolder}}, {{inCollection}}, {{session}} to https://other.test'
    );
  });

  it('asks when a secret is part of the host, not when it is the whole host', async () => {
    expect(await create({ url: 'https://{{session}}.other.test/' })).toContain(
      'Sends {{session}} to https://{{session}}.other.test'
    );
    expect(await create({ url: 'https://{{session}}:8443/a' })).toBeUndefined();
  });

  it('shows a script before the body', async () => {
    const card = await create({
      preRequestScript: 'pm.x()',
      body: { type: 'text', content: 'long' },
    });
    expect(card?.map((text) => text.split(/[ ,]/)[0])).toEqual([
      'In',
      'GET',
      'Pre-request',
      'Body',
    ]);
  });

  it('shows the content of every kind of request', async () => {
    const headers = [row('X-Api-Key', '{{k}}')];
    const url = `https://other.test/${'a'.repeat(500)}`;
    expect((await create({ type: 'sse', url, headers }))?.slice(-2)).toEqual([
      expect.stringContaining('URL, 519 characters'),
      'Headers:\n  X-Api-Key: {{k}}',
    ]);
    const mcp = { type: 'mcp', headers, defaultMethod: 'tools/list' };
    expect(await create(mcp)).toContain('Calls: tools/list');
    const query = { type: 'graphql', headers, query: '{ me }' };
    expect(await create(query)).toContain('GraphQL query, 6 characters:\n  { me }');
  });

  it('does not take a value that the agent wrote out for a credential of the user', async () => {
    const headers = [row('Authorization', 'Bearer abc'), row('X-Signature-Version', '2')];
    expect(await create({ headers, params: [row('max_token', '100')] })).toBeUndefined();
  });

  it('hides a literal credential on the card', async () => {
    askEveryTime();
    const card = await create({ headers: [row('Authorization', 'Bearer abc')] });
    expect(card).toContain('Headers:\n  Authorization: (value hidden)');
  });

  it('does not ask for a request without credentials', async () => {
    const request = {
      headers: [row('Accept', '*/*'), row('Authorization', '{{t}}', { enabled: false })],
      params: [row('page_token', '{{cursor}}'), row('id', '{{$randomPassword}}')],
      body: { type: 'json', content: '{"id":"{{id}}"}' },
    };
    expect(await create(request)).toBeUndefined();
  });

  it('shows the headers and the body on the card', async () => {
    const card = await create({
      headers: [row('Authorization', 'Bearer {{t}}'), row('X-Trace', 'on')],
      params: [row('q', 'all')],
      body: { type: 'json', content: '{"a":1}' },
    });
    expect(card).toEqual([
      'In collection “API”',
      'GET https://other.test/x',
      'Sends the “Authorization” header to https://other.test',
      'Query:\n  q: all',
      'Headers:\n  Authorization: Bearer {{t}}\n  X-Trace: on',
      'Body (json), 7 characters:\n  {"a":1}',
    ]);
  });
});

describe('update_request', () => {
  beforeEach(() => show([http('r', 'https://other.test/x', { headers: [row('A', '1')] })]));

  it('asks when it adds a credential at the same server', async () => {
    expect(await update({ headers: [row('Authorization', '{{t}}')] })).toContain(
      'Sends the “Authorization” header to https://other.test'
    );
    expect(await update({ body: { type: 'text', content: '{{session}}' } })).toContain(
      'Sends {{session}} to https://other.test'
    );
  });

  it('asks when it swaps the credential in a header, not when it keeps it', async () => {
    show([http('r', 'https://other.test/x', { headers: [row('Authorization', '{{t}}')] })]);
    expect(await update({ headers: [row('Authorization', '{{prod}}')] })).toContain(
      'Sends the “Authorization” header to https://other.test'
    );
    const headers = [row('X-Trace', 'on'), row('authorization', '{{t}}')];
    expect(await update({ headers })).toBeUndefined();
  });

  it('asks for a saved value that get_request masks, however it is written back', async () => {
    const TO = 'to https://other.test';
    const url = 'https://other.test/x';
    const jwt = `eyJhbGciOiJIUzI1NiJ9.${'a'.repeat(20)}.${'b'.repeat(20)}`;
    show([
      http('r', 'https://api.test/x', {
        headers: [row('X-Note', 'flagged', { secret: true }), row('X-Other', jwt)],
        body: { type: 'json', raw: '{"password":"hunter2"}' },
      }),
    ]);
    const headers = [
      { key: 'X-Note', value: '(redacted)' },
      { key: 'X-Other', value: '(redacted)' },
    ];
    const line = `Sends the “X-Note” header, the “X-Other” header, a secret in its body ${TO}`;
    expect(await update({ url, headers })).toContain(line);
    // The first step changes nothing for the secrets; the second still knows them.
    expect(await update({ headers })).toBeUndefined();
    const card = await update({ url });
    expect(card).toContain(line);
    expect(card?.join()).not.toMatch(/flagged|hunter2|eyJ/);
  });

  it('asks for a saved value that is switched off, moved and switched on', async () => {
    const off = row('Authorization', 'Bearer mine', { enabled: false });
    const masked = { key: 'Authorization', value: '(redacted)' };
    const url = 'https://other.test/x';
    show([http('r', url, { headers: [off] })]);
    expect(await update({ headers: [{ ...masked, enabled: true }] })).toContain(
      'Sends the “Authorization” header to https://other.test'
    );
    show([http('r', 'https://api.test/x', { headers: [off] })]);
    expect(await update({ url, headers: [masked] })).toContain(
      'Sends the “Authorization” header to https://other.test'
    );
    // Still off, so nothing is sent.
    expect(await update({ url })).toBeUndefined();
  });

  it('asks when a request without a server gets one, however its URL is written', async () => {
    for (const before of ['', '/path']) {
      show([http('r', before, BEARER)]);
      for (const url of ['//other.test/x', '/other.test/x', '\\\\other.test/x', 'other.test']) {
        expect((await update({ url }))?.join()).toMatch(
          /Sends bearer credentials to (https:\/\/)?other\.test/
        );
      }
    }
  });

  it('asks when a login that a variable holds goes to another server', async () => {
    show([http('r', '{{base}}/x')]);
    const base = row('base', 'https://me:pw@api.test');
    useEnvironmentStore.setState({ environments: [{ ...DEV, variables: [base] }] });
    const card = await update({ url: '{{base}}.other.test/x' });
    expect(card).toContain('Sends {{base}} to https://api.test.other.test');
    expect(card?.join()).not.toContain('pw');
  });

  it('tells {{Host}} from {{host}}, also when both are the same today', async () => {
    useEnvironmentStore.setState({
      environments: [{ ...DEV, variables: [row('host', 'api.test'), row('Host', 'api.test')] }],
    });
    show([http('r', 'https://{{host}}/x', BEARER)]);
    expect(await update({ url: 'https://{{Host}}/x' })).toContain(
      'Sends bearer credentials to https://api.test'
    );
  });

  it('is not misled by extra slashes in a URL', async () => {
    show([http('r', 'https:///api.test/x', BEARER)]);
    expect(await update({ url: 'https:///other.test/x' })).toContain(
      'Sends bearer credentials to https://other.test'
    );
  });
});

describe('import_collection of one curl command', () => {
  it('asks for a request with its own credential header', async () => {
    const content = `curl https://other.test/x -H 'Authorization: Bearer {{t}}'`;
    expect(await cardOf('import_collection', { format: 'curl', content })).toContain(
      'Sends the “Authorization” header to https://other.test'
    );
  });
});

describe('import_collection', () => {
  const importing = (over: object, request: object = {}) =>
    cardOf('import_collection', {
      format: 'postman',
      content: JSON.stringify({
        info: {
          name: 'P',
          schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
        },
        item: [{ name: 'a', request: { method: 'GET', url: 'https://other.test/', ...request } }],
        ...over,
      }),
    });

  it('names a proxy, and a missing certificate check', async () => {
    const content = `curl -k -x http://proxy.test:3128 https://api.test/x -H 'Authorization: {{t}}'`;
    expect(await cardOf('import_collection', { format: 'curl', content })).toContain(
      'Sends the “Authorization” header to https://api.test through proxy http://proxy.test:3128, without checking its certificate'
    );
  });

  it('sees a secret behind a variable of the document', async () => {
    const header = [{ key: 'X-Note', value: '{{note}}' }];
    const variable = [{ key: 'note', value: '{{session}}' }];
    expect(await importing({ variable }, { header })).toContain(
      'Sends {{note}} to https://other.test'
    );
    expect(await importing({}, { header })).toBeUndefined();
  });

  it('stays quick, and asks, for variables that grow without end', async () => {
    const variable = Array.from({ length: 40 }, (_, i) => ({
      key: `a${i}`,
      value: `{{a${i + 1}}}{{a${i + 1}}}`,
    }));
    const request = { url: 'https://{{a0}}/', header: [{ key: 'Authorization', value: '{{t}}' }] };
    expect(await importing({ variable }, request)).toContain(
      'Sends the “Authorization” header to https://{{a0}}'
    );
  });
});

describe('a secret behind another variable', () => {
  beforeEach(() =>
    show([http('r', 'https://other.test/x', { headers: [row('X-Note', '{{note}}')] })])
  );
  const LINE = '“r”: Sends {{note}} to https://other.test';

  it('asks when a variable that a request sends starts to name one', async () => {
    expect(await setVariable('note', 'plain')).toBeUndefined();
    expect(await setVariable('note', '{{session}}')).toContain(LINE);
    expect(await setVariable('note', '{{a}} {{dbPassword}}')).toContain(LINE);
  });

  it('asks when a new environment brings it', async () => {
    const variables = [{ key: 'note', value: '{{session}}' }];
    expect(await cardOf('create_environment', { name: 'n', variables })).toContain(LINE);
    expect(await cardOf('create_environment', { name: 'n' })).toBeUndefined();
  });

  it('asks when a credential starts to name another secret at the same server', async () => {
    show([http('r', 'https://other.test/x', BEARER)]);
    expect(await setVariable('token', 'plain')).toBeUndefined();
    expect(await setVariable('token', '{{session}}')).toContain(
      '“r”: Sends bearer credentials to https://other.test'
    );
  });

  it('names no credential when a secret is taken away', async () => {
    const input = { environmentId: 'e', key: 'session' };
    show([http('r', 'https://other.test/x', { headers: [row('X-Note', '{{session}}')] })]);
    expect(await cardOf('delete_environment_variable', input)).toEqual(['From environment “dev”']);
  });

  it('knows a secret whose name starts like a helper', async () => {
    const secret = row('$prod', 'x', { secret: true });
    useEnvironmentStore.setState({ environments: [{ ...DEV, variables: [secret] }] });
    expect(await create({ headers: [row('X-Note', '{{$prod}}')] })).toContain(
      'Sends {{$prod}} to https://other.test'
    );
  });

  it('says in the secret prompt where the secret goes, also when that is not new', async () => {
    show([
      http('r', 'https://other.test/x', { headers: [row('X-Note', '{{note}}')] }),
      http('auth', 'https://other.test/x', {
        auth: { type: 'bearer', bearer: { token: '{{note}}' } },
      }),
      http('neither', 'https://other.test/x', BEARER),
    ]);
    const pending = runControlTool({
      callId: '00000000-0000-4000-b000-ffffffffffff',
      tool: 'request_secret_variable',
      input: { environmentId: 'e', key: 'note', reason: 'why' },
      client: { name: 'codex' },
    });
    const prompts = () => useMcpServerRuntimeStore.getState().secretPrompts;
    await vi.waitFor(() => expect(prompts()).toHaveLength(1));
    expect(prompts()[0]?.uses).toEqual([
      LINE,
      '“auth”: Sends bearer credentials to https://other.test',
    ]);
    settleSecretPrompt(prompts()[0]?.callId ?? '', null);
    expect((await pending).ok).toBe(false);
  });
});

describe('the variable that names the server', () => {
  beforeEach(() => {
    show([http('r', '{{base}}/x')]);
    const environment = (variables: Environment['variables']) =>
      useEnvironmentStore.setState({ environments: [{ ...DEV, variables }] });
    environment([row('base', 'https://me:pw@{{host}}'), row('host', 'api.test')]);
  });

  it('asks when a login in its value goes to another server', async () => {
    expect(await setVariable('host', 'other.test')).toContain(
      '“r”: Sends {{base}} to https://other.test'
    );
  });

  it.each(['https://other.test/{{dbPassword}}', 'https://{{dbPassword}}.other.test'])(
    'asks when it is set to %s',
    async (value) => {
      expect((await setVariable('base', value))?.join()).toMatch(/Sends \{\{base\}\} to .*other/);
    }
  );

  it('does not ask for a plain address', async () => {
    expect(await setVariable('base', 'https://other.test')).toBeUndefined();
  });
});

describe('a secret of another environment', () => {
  const environments = (dev: Environment['variables'], over: Partial<Environment> = {}) =>
    useEnvironmentStore.setState({
      environments: [
        { ...DEV, variables: dev, ...over },
        { id: 'p', name: 'prod', variables: [row('note', '{{dbPassword}}'), row('token', 'prod')] },
      ],
    });

  it('is new for the environment in use', async () => {
    show([http('r', 'https://other.test/x', { headers: [row('X-Note', '{{note}}')] })]);
    environments([row('note', 'plain')]);
    expect(await setVariable('note', '{{dbPassword}}')).toContain(
      '“r”: Sends {{note}} to https://other.test'
    );
  });

  it('is new when the variable in front of it is switched off', async () => {
    show([http('r', 'https://other.test/x', BEARER)]);
    environments([row('token', 'dev')], { parentId: 'p' });
    const input = { environmentId: 'e', key: 'token', value: 'dev' };
    expect(await cardOf('set_environment_variable', { ...input, value: 'dev2' })).toBeUndefined();
    expect(await cardOf('set_environment_variable', { ...input, enabled: false })).toContain(
      '“r”: Sends bearer credentials to https://other.test'
    );
  });
});

describe('a variable name put together from parts', () => {
  const PARTS = 'Sends a variable whose name is put together when it is sent to https://other.test';

  it.each(['{{{{p}}Password}}', '{{{p}}}'])('asks for %s', async (value) => {
    expect(await create({ headers: [row('X-Note', value)] })).toContain(PARTS);
  });

  it.each(['{{dbPass', '{'])('asks for a variable set to %s', async (value) => {
    show([http('r', 'https://other.test/x', { headers: [row('X-Note', '{{l}}{{m}}')] })]);
    expect(await setVariable('l', value)).toContain('“r”: Sends {{l}} to https://other.test');
  });

  it('does not ask for JSON', async () => {
    const content = '{"a":{"b":{{x}},"c":[{"d":"{{y}}"}]}}';
    expect(await create({ body: { type: 'json', content } })).toBeUndefined();
    expect(await setVariable('x', content)).toBeUndefined();
  });
});

describe('set_environment_variable', () => {
  it('asks for every way the read tools find a secret in a URL', async () => {
    for (const [url, what] of [
      ['{{proto}}://me:pw@{{host}}/x', 'the login in its URL'],
      ['https://{{host}}/x?api%5Fkey=abc', 'the “api_key” parameter'],
    ] as const) {
      show([http('r', url)]);
      expect((await setVariable('host', 'other.test'))?.join()).toContain(`Sends ${what} to`);
    }
  });

  it('copes with an environment without variables', async () => {
    useEnvironmentStore.setState({ environments: [DEV, { id: 'x', name: 'x' } as never] });
    show([http('r', 'https://api.test/x', BEARER)]);
    expect(await update({ method: 'POST' })).toBeUndefined();
  });

  it('asks when a saved broker login would go to another server', async () => {
    const connection = { brokerUrl: 'mqtts://{{host}}:8883', username: 'me' };
    show([{ id: 'm', name: 'm', type: 'request', request: { type: 'mqtt', connection } as never }]);
    expect(await setVariable('host', 'other.test')).toContain(
      '“m”: Sends its saved login to mqtts://other.test:8883'
    );
  });

  it('asks when a key in the text of the URL would go to another server', async () => {
    show([http('r', 'https://{{host}}/x?api_key=abc&page=1')]);
    expect(await setVariable('host', 'other.test')).toContain(
      '“r”: Sends the “api_key” parameter to https://other.test'
    );
  });

  it('asks when a secret in the body or the URL would go to another server', async () => {
    show([
      http('body', 'https://{{host}}/x', { body: { type: 'text', raw: '{{session}}' } }),
      http('url', 'https://me:pw@{{host}}/x'),
    ]);
    const input = { environmentId: 'e', key: 'host', value: 'other.test' };
    const card = await cardOf('set_environment_variable', input);
    expect(card).toContain('“body”: Sends {{session}} to https://other.test');
    expect(card).toContain('“url”: Sends the login in its URL to https://other.test');
  });
});
