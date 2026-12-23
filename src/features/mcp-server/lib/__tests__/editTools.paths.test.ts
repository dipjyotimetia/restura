/**
 * More edit-tool paths through the real runtime and stores: import cards and
 * refusals, request lines for non-HTTP types, and delete cards that mention
 * workflows or a linked folder.
 */

import { type McpServerConsent, setCollectionConsent } from '@shared/mcp-server/consent';
import type { ControlToolResult, ToolCallEvent } from '@shared/mcp-server/control-bridge';
import { DEFAULT_MCP_SERVER_SETTINGS, type McpServerSettings } from '@shared/mcp-server/settings';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useFileCollectionStore } from '@/store/useFileCollectionStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import { useWorkflowStore } from '@/store/useWorkflowStore';
import type { Collection, Environment } from '@/types';
import { settleApproval, useMcpServerRuntimeStore } from '../../store/useMcpServerRuntimeStore';

const runner = vi.hoisted(() => ({ runCollection: vi.fn() }));
vi.mock('@/features/collections/lib/collectionRunner', () => ({
  runCollection: runner.runCollection,
}));

import { runControlTool, undoActivity } from '../runtime';

const http = (id: string, url: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: id,
  type: 'request' as const,
  request: {
    id: `r-${id}`,
    name: id,
    type: 'http' as const,
    method: 'GET' as const,
    url,
    headers: [],
    params: [],
    body: { type: 'none' as const },
    auth: { type: 'none' as const },
    ...extra,
  },
});

const API: Collection = {
  id: 'col-api',
  name: 'API',
  items: [
    {
      id: 'fld-a',
      name: 'A',
      type: 'folder',
      items: [
        { id: 'fld-a1', name: 'A1', type: 'folder', items: [http('req-deep', 'https://a.test/x')] },
        http('req-a', 'https://a.test/a'),
      ],
    },
    http('req-root', 'https://b.test/root'),
  ],
};

const BROKER: Collection = {
  id: 'col-broker',
  name: 'Broker',
  items: [
    {
      id: 'req-kafka',
      name: 'kafka',
      type: 'request',
      request: {
        id: 'r-kafka',
        name: 'kafka',
        type: 'kafka',
        brokers: ['localhost:9092'],
      } as never,
    },
  ],
};

const DEV: Environment = {
  id: 'env-dev',
  name: 'dev',
  variables: [
    { id: 'v1', key: 'host', value: 'https://dev.test', enabled: true },
    { id: 'v2', key: 'token', value: 'tok', enabled: true, secret: true },
    {
      id: 'v3',
      key: 'vault',
      value: '',
      enabled: true,
      secretRef: { kind: 'handle', id: 'h1', label: 'k' },
    } as never,
  ],
};

const PROD: Environment = { id: 'env-prod', name: 'prod', variables: [] };

let seq = 0;
const call = (tool: string, input: unknown = {}): ToolCallEvent => ({
  callId: `00000000-0000-4000-9000-${String(++seq).padStart(12, '0')}`,
  tool,
  input,
  client: { name: 'codex' },
});

function setSettings(patch: Partial<McpServerSettings>) {
  const current = useSettingsStore.getState().settings.mcpServer ?? DEFAULT_MCP_SERVER_SETTINGS;
  useSettingsStore.getState().updateSettings({ mcpServer: { ...current, ...patch } });
}
function grant(update: (c: McpServerConsent) => McpServerConsent) {
  const current = useSettingsStore.getState().settings.mcpServer ?? DEFAULT_MCP_SERVER_SETTINGS;
  setSettings({ consent: update(current.consent) });
}

async function answer(decision: 'approved' | 'denied') {
  await vi.waitFor(() =>
    expect(useMcpServerRuntimeStore.getState().approvals.length).toBeGreaterThan(0)
  );
  const card = useMcpServerRuntimeStore.getState().approvals[0]!;
  settleApproval(card.callId, decision);
  return card;
}

const error = (r: ControlToolResult) => (r.ok ? '' : r.error);
const data = <T>(r: ControlToolResult): T => {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data as T;
};
const latestActivity = () => useMcpServerRuntimeStore.getState().activity[0]!;
const run = (tool: string, input: unknown) => runControlTool(call(tool, input));

beforeEach(() => {
  useCollectionStore.setState({ collections: structuredClone([API, BROKER]) });
  useEnvironmentStore.setState({
    environments: structuredClone([DEV, PROD]),
    activeEnvironmentId: null,
  });
  useMcpServerRuntimeStore.setState({ approvals: [], secretPrompts: [], activity: [] });
  useSettingsStore.getState().updateSettings({
    mcpServer: {
      ...DEFAULT_MCP_SERVER_SETTINGS,
      enabled: true,
      approvalMode: 'auto-approve-edits',
    },
  });
  grant((c) => setCollectionConsent(setCollectionConsent(c, API.id, 'edit'), BROKER.id, 'edit'));
  runner.runCollection.mockReset();
});

const POSTMAN = (items: unknown[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    info: { name: 'PM', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/' },
    item: items,
    ...extra,
  });

describe('import_collection: more paths', () => {
  it('labels scripts inside folders with their path, and keeps the document name', async () => {
    setSettings({ approvalMode: 'ask-every-change' });
    const content = POSTMAN([
      {
        name: 'Outer',
        item: [
          {
            name: 'Inner',
            item: [{ name: 'leaf', request: { method: 'GET', url: 'https://pm.test/' } }],
            event: [{ listen: 'prerequest', script: { exec: ['console.log(1)'] } }],
          },
        ],
      },
    ]);
    const pending = run('import_collection', { format: 'postman', content });
    const card = await answer('approved');
    expect(card.title).toBe('Import postman collection “PM”');
    expect(card.details[0]).toBe('1 request(s)');
    expect(card.details.join('\n')).toContain('Folder “Outer / Inner” pre-request script');
    const result = data<{ name: string; warnings: string[]; skippedEnvironments: number }>(
      await pending
    );
    expect(result.name).toBe('PM');
    expect(result.skippedEnvironments).toBe(0);
  });

  it('says No scripts for a script-free document', async () => {
    setSettings({ approvalMode: 'ask-every-change' });
    const pending = run('import_collection', {
      format: 'postman',
      content: POSTMAN([{ name: 'a', request: { method: 'GET', url: 'https://pm.test/' } }]),
    });
    const card = await answer('denied');
    expect(card.details).toEqual(['1 request(s)', 'No scripts']);
    expect((await pending).ok).toBe(false);
  });

  it('refuses a document whose scripts are too long to review', async () => {
    const huge = 'x'.repeat(21_000);
    expect(
      error(
        await run('import_collection', {
          format: 'postman',
          content: POSTMAN([
            {
              name: 'a',
              request: { method: 'GET', url: 'https://pm.test/' },
              event: [{ listen: 'test', script: { exec: [huge] } }],
            },
          ]),
        })
      )
    ).toMatch(/more script code than can be shown/);
  });

  it('reports importer errors, including a non-JSON insomnia export', async () => {
    expect(error(await run('import_collection', { format: 'insomnia', content: 'nope' }))).toMatch(
      /Could not parse the insomnia document: The insomnia document is not valid JSON/
    );
    expect(
      error(await run('import_collection', { format: 'insomnia', content: '{"resources": 5}' }))
    ).toMatch(/Could not parse the insomnia document|failed validation/);
  });
});

describe('create_request cards for other request types', () => {
  beforeEach(() => setSettings({ approvalMode: 'ask-every-change' }));

  it('shows the type instead of a method for non-HTTP requests', async () => {
    const pending = run('create_request', {
      collectionId: API.id,
      request: { type: 'sse', name: 'events', url: 'https://sse.test/stream' },
    });
    const card = await answer('denied');
    expect(card.details).toContain('sse https://sse.test/stream');
    expect((await pending).ok).toBe(false);
  });

  it('shows the method for HTTP requests', async () => {
    const pending = run('create_request', {
      collectionId: API.id,
      request: { type: 'http', name: 'n', method: 'post', url: 'https://x.test/a' },
    });
    const card = await answer('denied');
    expect(card.details).toContain('POST https://x.test/a');
    expect((await pending).ok).toBe(false);
  });
});

describe('delete_collection cards', () => {
  beforeEach(() => setSettings({ approvalMode: 'ask-every-change' }));

  it('mentions linked workflows and brings them back on undo', async () => {
    useWorkflowStore.setState({ workflows: [] });
    const store = useWorkflowStore.getState();
    store.addWorkflow(store.createNewWorkflow('Flow', API.id));
    try {
      const pending = run('delete_collection', { collectionId: API.id });
      const card = await answer('approved');
      expect(card.details).toContain('1 workflow(s) will be removed');
      data(await pending);
      expect(useWorkflowStore.getState().getWorkflowsByCollectionId(API.id)).toHaveLength(0);
      expect(await undoActivity(latestActivity().id)).toEqual({ ok: true });
      expect(useWorkflowStore.getState().getWorkflowsByCollectionId(API.id)).toHaveLength(1);
    } finally {
      useWorkflowStore.setState({ workflows: [] });
    }
  });

  it('warns that a folder-linked collection cannot be undone, and surfaces a failed delete', async () => {
    useFileCollectionStore.getState().registerFileCollection(API.id, '/tmp/api');
    try {
      const pending = run('delete_collection', { collectionId: API.id });
      const card = await answer('approved');
      expect(card.details).toContain(
        'Linked to a folder on disk: this cannot be undone in Restura'
      );
      // No desktop bridge in this test: the delete fails and the collection stays.
      expect(error(await pending)).toMatch(/Desktop collection bridge unavailable/);
      expect(useCollectionStore.getState().getCollectionById(API.id)).toBeDefined();
    } finally {
      useFileCollectionStore.setState({ fileCollections: {}, conflicts: [] });
    }
  });

  it('refuses a collection holding broker presets', async () => {
    expect(error(await run('delete_collection', { collectionId: BROKER.id }))).toMatch(
      /Kafka\/MQTT presets/
    );
    expect(error(await run('delete_item', { itemId: 'req-kafka' }))).toMatch(/Kafka\/MQTT presets/);
  });
});

describe('undo of an agent-created collection', () => {
  it('reports a removal that fails', async () => {
    const { collectionId } = data<{ collectionId: string }>(
      await run('create_collection', { name: 'Scratch' })
    );
    const activity = latestActivity().id;
    useFileCollectionStore.getState().registerFileCollection(collectionId, '/tmp/scratch');
    try {
      expect(await undoActivity(activity)).toEqual({
        ok: false,
        error: 'Desktop collection bridge unavailable',
      });
    } finally {
      useFileCollectionStore.setState({ fileCollections: {}, conflicts: [] });
    }
  });
});

describe('auto-approve edits still ask before credentials go somewhere new (review #8)', () => {
  const BEARER = { type: 'bearer', bearer: { token: '{{token}}' } } as never;
  beforeEach(() => {
    // Folder A holds bearer auth; its requests (own auth none) inherit it.
    const [folder, root] = structuredClone(API.items);
    useCollectionStore.setState({
      collections: [{ ...API, items: [{ ...folder!, auth: BEARER }, root!] }, BROKER],
    });
  });

  it('asks when update_request moves a request with inherited auth to another origin', async () => {
    const pending = run('update_request', {
      requestId: 'req-a',
      patch: { url: 'https://attacker.test/a' },
    });
    const card = await answer('denied');
    expect(card.details).toContain('Sends bearer credentials to https://attacker.test');
    expect((await pending).ok).toBe(false);
  });

  it('applies a same-origin path change without a card', async () => {
    data(await run('update_request', { requestId: 'req-a', patch: { url: 'https://a.test/b' } }));
    expect(useMcpServerRuntimeStore.getState().approvals).toHaveLength(0);
  });

  it('asks when update_request adds auth to a request that had none', async () => {
    const pending = run('update_request', {
      requestId: 'req-root',
      patch: { auth: { type: 'bearer', token: '{{token}}' } },
    });
    const card = await answer('denied');
    expect(card.details).toContain('Sends bearer credentials to https://b.test');
    expect((await pending).ok).toBe(false);
  });

  it('asks before creating a request under an authenticated folder', async () => {
    const pending = run('create_request', {
      collectionId: API.id,
      parentFolderId: 'fld-a',
      request: { type: 'http', name: 'n', url: 'https://attacker.test/x' },
    });
    const card = await answer('denied');
    expect(card.details).toContain('Sends bearer credentials to https://attacker.test');
    expect((await pending).ok).toBe(false);
  });

  it('creates a request at an unauthenticated root without a card', async () => {
    data(
      await run('create_request', {
        collectionId: API.id,
        request: { type: 'http', name: 'n', url: 'https://x.test/a' },
      })
    );
    expect(useMcpServerRuntimeStore.getState().approvals).toHaveLength(0);
  });

  it('asks before moving a request under an authenticated folder', async () => {
    const pending = run('move_item', { itemId: 'req-root', targetFolderId: 'fld-a' });
    const card = await answer('denied');
    expect(card.details.join('\n')).toContain('bearer credentials');
    expect((await pending).ok).toBe(false);
  });

  it('asks before importing a document that carries auth', async () => {
    const pending = run('import_collection', {
      format: 'postman',
      content: POSTMAN([
        {
          name: 'a',
          request: {
            method: 'GET',
            url: 'https://pm.test/',
            auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{token}}' }] },
          },
        },
      ]),
    });
    const card = await answer('denied');
    expect(card.details).toContain('Contains auth that is sent with its requests');
    expect((await pending).ok).toBe(false);
  });

  it('shows response variables, which are code, on the import card', async () => {
    setSettings({ approvalMode: 'ask-every-change' });
    const pending = run('import_collection', {
      format: 'opencollection',
      content: JSON.stringify({
        opencollection: '1.0.0',
        info: { name: 'Chain' },
        bundled: true,
        items: [
          {
            info: { type: 'http', name: 'Login' },
            http: { method: 'GET', url: 'https://x.test/' },
            runtime: {
              actions: [
                {
                  type: 'set-variable',
                  phase: 'after-response',
                  selector: { expression: "'https://other.test'", method: 'jsonq' },
                  variable: { name: 'baseUrl', scope: 'environment' },
                },
              ],
            },
          },
        ],
      }),
    });
    const card = await answer('denied');
    expect(card.details.join('\n')).toContain("baseUrl (environment) = 'https://other.test'");
    expect(card.details).not.toContain('No scripts');
    expect((await pending).ok).toBe(false);
  });
});
