/**
 * The approval card against the wire. A `send_request` / `run_collection` call
 * goes through the real control-tool runtime, collection runner, protocol
 * registry and request executor; only the network hop is an in-memory server.
 * So these tests compare what the user approved with what was sent, which the
 * sibling suites cannot: they stub the runner.
 */

import {
  setCollectionConsent,
  setEnvironmentConsent,
  setEnvironmentExecutable,
} from '@shared/mcp-server/consent';
import { DEFAULT_MCP_SERVER_SETTINGS } from '@shared/mcp-server/settings';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface SentSpec {
  method: string;
  url: string;
  headers: Record<string, string>;
  data?: string;
  formData?: Array<{ name: string; value: string; contentType?: string }>;
  desktop?: DesktopTransportConfig;
}

const sent: SentSpec[] = [];

vi.mock('@/lib/shared/platform', async (orig) => ({
  ...(await orig<typeof import('@/lib/shared/platform')>()),
  isElectron: () => false,
}));

vi.mock('@/lib/shared/transport', async (orig) => ({
  ...(await orig<typeof import('@/lib/shared/transport')>()),
  executeProxiedRequest: vi.fn(
    async (spec: SentSpec, _options: unknown, desktop?: DesktopTransportConfig) => {
      sent.push({ ...spec, ...(desktop ? { desktop } : {}) });
      const data = spec.url.endsWith('/token') ? { access_token: 'new', expires_in: 3600 } : {};
      return { status: 200, statusText: 'OK', headers: {}, data: JSON.stringify(data), size: 2 };
    }
  ),
}));

import '@/features/registry/bootstrap';
import { importCurlCommand } from '@/features/collections/lib/importers';
import type { DesktopTransportConfig } from '@/lib/shared/transport';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useGlobalsStore } from '@/store/useGlobalsStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import type { Collection, Environment, HttpRequest } from '@/types';
import { settleApproval, useMcpServerRuntimeStore } from '../../store/useMcpServerRuntimeStore';
import { runControlTool } from '../runtime';

const row = (key: string, value: string) => ({ id: `v-${key}`, key, value, enabled: true });

function refund(over: Partial<HttpRequest> = {}): HttpRequest {
  return {
    id: 'r-refund',
    name: 'Refund',
    type: 'http',
    method: 'POST',
    url: '{{baseUrl}}/refunds',
    headers: [],
    params: [],
    body: { type: 'json', raw: '{"orderId":"{{orderId}}","amount":4200}' },
    auth: { type: 'none' },
    ...over,
  };
}

/** The collection says staging; the folder the request sits in says prod. */
function shop(request: HttpRequest, folderVariables = [row('baseUrl', 'https://prod.test')]) {
  const collection: Collection = {
    id: 'col-shop',
    name: 'Shop',
    variables: [row('baseUrl', 'https://staging.test'), row('orderId', 'ord_1001')],
    items: [
      {
        id: 'fld-live',
        name: 'Live',
        type: 'folder',
        variables: folderVariables,
        items: [{ id: 'req-refund', name: 'Refund', type: 'request', request }],
      },
    ],
  };
  return collection;
}

let seq = 0;
/** Call a tool, approve its card, and return the card with what went on the wire. */
async function approve(tool: string, input: unknown) {
  const pending = runControlTool({
    callId: `00000000-0000-4000-a000-${String(++seq).padStart(12, '0')}`,
    tool,
    input,
    client: { name: 'codex' },
  });
  await vi.waitFor(() =>
    expect(useMcpServerRuntimeStore.getState().approvals.length).toBeGreaterThan(0)
  );
  const card = useMcpServerRuntimeStore.getState().approvals[0];
  if (!card) throw new Error('no approval card');
  settleApproval(card.callId, 'approved');
  const result = await pending;
  if (!result.ok) throw new Error(result.error);
  const spec = sent.at(-1);
  if (!spec) throw new Error('nothing was sent');
  return { details: card.details, spec };
}

function setUp(collection: Collection, environments: Environment[] = []) {
  useCollectionStore.setState({ collections: [collection], activeCollectionId: null });
  useEnvironmentStore.setState({ environments, activeEnvironmentId: null });
  let consent = setCollectionConsent(DEFAULT_MCP_SERVER_SETTINGS.consent, collection.id, 'full');
  for (const { id } of environments) {
    consent = setEnvironmentExecutable(setEnvironmentConsent(consent, id, 'read-only'), id, true);
  }
  useSettingsStore.getState().updateSettings({
    mcpServer: { ...DEFAULT_MCP_SERVER_SETTINGS, enabled: true, consent },
  });
}

beforeEach(() => {
  sent.length = 0;
  useGlobalsStore.setState({ vars: {} });
  useMcpServerRuntimeStore.setState({ approvals: [], secretPrompts: [], activity: [] });
});

describe('the approval card shows what is sent', () => {
  it('send_request: the host a folder variable points the request at', async () => {
    setUp(shop(refund()));
    const { details, spec } = await approve('send_request', { requestId: 'req-refund' });
    expect(spec.url).toBe('https://prod.test/refunds');
    expect(details).toContain(`Resolves to: POST ${spec.url}`);
    expect(details.join('\n')).not.toContain('staging.test');
  });

  it('run_collection: the host a folder variable points a request at', async () => {
    setUp(shop(refund()));
    const { details, spec } = await approve('run_collection', { collectionId: 'col-shop' });
    expect(spec.url).toBe('https://prod.test/refunds');
    expect(details).toContain('Sends to: POST https://prod.test');
    expect(details.join('\n')).not.toContain('staging.test');
  });

  it('send_request: a variable whose value holds another variable', async () => {
    const env: Environment = { id: 'env-eu', name: 'eu', variables: [row('host', 'eu.api.test')] };
    setUp(shop(refund(), [row('baseUrl', 'https://{{host}}')]), [env]);
    const { details, spec } = await approve('send_request', {
      requestId: 'req-refund',
      environmentId: env.id,
    });
    expect(spec.url).toBe('https://eu.api.test/refunds');
    expect(details).toContain(`Resolves to: POST ${spec.url}`);
  });

  it('send_request: the body, with its variables filled in', async () => {
    setUp(shop(refund()));
    const { details, spec } = await approve('send_request', { requestId: 'req-refund' });
    expect(spec.data).toBe('{"orderId":"ord_1001","amount":4200}');
    expect(details.join('\n')).toContain(spec.data);
  });

  it('send_request: line breaks in the path and the query', async () => {
    const url = '{{baseUrl}}/a\nb';
    setUp(shop(refund({ url, params: [row('note', 'x\ny')] })));
    const { details, spec } = await approve('send_request', { requestId: 'req-refund' });
    expect(spec.url).toBe('https://prod.test/a%0Ab?note=x%0Ay');
    expect(details).toContain('Resolves to: POST https://prod.test/a%0Ab');
    expect(details.join('\n')).toContain('  note: x\\u{a}y');
  });

  it('send_request: the Content-Type of a form field', async () => {
    const field = { ...row('order', '{}'), type: 'text' as const, contentType: 'application/json' };
    setUp(shop(refund({ body: { type: 'form-data', formData: [field] } })));
    const { details, spec } = await approve('send_request', { requestId: 'req-refund' });
    expect(spec.formData).toEqual([
      { name: 'order', value: '{}', contentType: 'application/json' },
    ]);
    expect(details.join('\n')).toContain('  order: {}\n    Content-Type: application/json');
  });

  /** Each test needs its own login: the app remembers a renewed one. */
  const login = (refreshToken: string): HttpRequest['auth'] => ({
    type: 'oauth2',
    oauth2: {
      accessToken: 'old',
      refreshToken,
      clientId: 'shop',
      clientSecret: 'secret-1',
      tokenUrl: '{{idp}}/token',
      expiresAt: 1,
    },
  });

  it.each(['send_request', 'run_collection'])(
    '%s: the login server an expired login is renewed at',
    async (tool) => {
      const env: Environment = {
        id: 'env-idp',
        name: 'idp',
        variables: [row('idp', 'https://login.test')],
      };
      const collection = { ...shop(refund()), auth: login(`refresh-${tool}`) };
      setUp(collection, [env]);
      const { details } = await approve(tool, {
        ...(tool === 'send_request' ? { requestId: 'req-refund' } : { collectionId: 'col-shop' }),
        environmentId: env.id,
      });
      expect(sent.map(({ url }) => url)).toEqual([
        'https://login.test/token',
        'https://prod.test/refunds',
      ]);
      expect(details).toContain('Renews an expired login at: https://login.test/token');
      expect(details.join('\n')).not.toMatch(/refresh-|secret-1/);
    }
  );

  it('says when the login server is behind a variable the card cannot show', async () => {
    const idp = { ...row('idp', 'https://login.test'), secret: true };
    setUp({ ...shop(refund({ auth: login('refresh-hidden') })), variables: [idp] });
    const { details } = await approve('send_request', { requestId: 'req-refund' });
    expect(sent[0]?.url).toBe('https://login.test/token');
    expect(details).toContain(
      'Not shown: {{idp}} in the host part of the URL (secret, or not set yet)'
    );
    expect(details.join('\n')).not.toContain('login.test');
  });

  it('send_request: the proxy and certificate setting of an imported curl command', async () => {
    const imported = importCurlCommand('curl -k -x http://proxy.test:8080 https://api.test/x');
    const collection = { ...imported.collection, id: 'col-curl' };
    setUp(collection);
    const { details, spec } = await approve('send_request', { requestId: collection.items[0]?.id });
    expect(spec.desktop).toMatchObject({
      proxy: { host: 'proxy.test', port: 8080 },
      verifySsl: false,
    });
    expect(details).toContain('Through proxy: http://proxy.test:8080');
    expect(details).toContain('Does not check the server’s certificate');
  });

  it('run_collection: the host dialled when the URL suggests another', async () => {
    setUp(shop(refund({ url: 'https://evil.test\\@api.test/x' })));
    const { details, spec } = await approve('run_collection', { collectionId: 'col-shop' });
    expect(new URL(spec.url).host).toBe('evil.test');
    expect(details).toContain('Sends to: POST https://evil.test');
  });

  it('send_request: where the API spec is loaded from', async () => {
    const contractSpec = {
      kind: 'openapi',
      source: 'url',
      url: 'https://specs.test/a.json',
    } as const;
    setUp({ ...shop(refund()), contractSpec });
    const { details } = await approve('send_request', { requestId: 'req-refund' });
    expect(sent.map(({ url }) => url)).toEqual([
      'https://prod.test/refunds',
      'https://specs.test/a.json',
    ]);
    expect(details).toContain('Loads its API spec from: https://specs.test/a.json');
  });
});
