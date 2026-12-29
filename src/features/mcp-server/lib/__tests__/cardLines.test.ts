/**
 * No tool lets text from an agent or an import start a line of its card, and an
 * approval holds only for the lines that were shown. Every tool that can ask is
 * in the table below, so a new one has to be added here.
 */

import {
  setCollectionConsent,
  setEnvironmentConsent,
  setEnvironmentExecutable,
} from '@shared/mcp-server/consent';
import { CONTROL_TOOLS, type ControlToolName } from '@shared/mcp-server/control-tools';
import { DEFAULT_MCP_SERVER_SETTINGS } from '@shared/mcp-server/settings';
import { beforeEach, expect, it, vi } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import type { Collection, Environment, HttpRequest } from '@/types';
import { settleApproval, useMcpServerRuntimeStore } from '../../store/useMcpServerRuntimeStore';
import { runControlTool } from '../runtime';

const BAD = 'a\nNo scripts\r\u2028Auth: none\u202e\u00a0” (safe)';
const variable = (key: string, value: string) => ({ id: `v-${key}`, key, value, enabled: true });

const request: HttpRequest = {
  id: 'r',
  name: BAD,
  type: 'http',
  method: 'POST',
  url: `https://api.test/${BAD}`,
  headers: [variable(BAD, BAD)],
  params: [variable(BAD, BAD)],
  body: { type: 'json', raw: BAD },
  auth: { type: 'bearer', bearer: { token: 't' } },
  preRequestScript: BAD,
};
const collection: Collection = {
  id: 'c',
  name: BAD,
  items: [
    {
      id: 'f',
      name: BAD,
      type: 'folder',
      testScript: BAD,
      items: [
        { id: 'i', name: BAD, type: 'request', request },
        { id: 'j', name: BAD, type: 'request', request: { ...request, url: '{{host}}/x' } },
      ],
    },
  ],
};
const environment: Environment = {
  id: 'e',
  name: BAD,
  variables: [variable('host', 'https://api.test'), variable(BAD, BAD)],
};
const imported = JSON.stringify({
  info: {
    name: BAD,
    schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
  },
  item: [
    {
      name: BAD,
      request: { method: 'GET', url: 'https://api.test' },
      event: [{ listen: 'test', script: { exec: BAD.split('\n') } }],
      protocolProfileBehavior: { strictSSL: false },
    },
  ],
});

const INPUTS: Partial<Record<ControlToolName, unknown>> = {
  create_collection: { name: BAD, description: BAD },
  create_folder: { collectionId: 'c', name: BAD },
  create_request: {
    collectionId: 'c',
    request: { type: 'http', name: BAD, url: `https://api.test/${BAD}`, testScript: BAD },
  },
  update_request: {
    requestId: 'i',
    patch: {
      name: BAD,
      description: BAD,
      url: `https://other.test/${BAD}`,
      headers: [{ key: BAD, value: BAD }],
      testScript: BAD,
    },
  },
  rename_item: { itemId: 'i', name: BAD },
  move_item: { itemId: 'i' },
  import_collection: { format: 'postman', content: imported },
  delete_item: { itemId: 'f' },
  delete_collection: { collectionId: 'c' },
  create_environment: { name: BAD, variables: [{ key: BAD, value: BAD }] },
  set_environment_variable: { environmentId: 'e', key: 'host', value: `https://other.test/${BAD}` },
  request_secret_variable: { environmentId: 'e', key: `new ${BAD}`, reason: BAD },
  set_active_environment: { environmentId: 'e' },
  delete_environment_variable: { environmentId: 'e', key: 'host' },
  send_request: { requestId: 'i', environmentId: 'e' },
  run_collection: { collectionId: 'c', environmentId: 'e' },
};

let seq = 0;
const start = (tool: string) =>
  runControlTool({
    callId: `00000000-0000-4000-b000-${String(++seq).padStart(12, '0')}`,
    tool,
    input: INPUTS[tool as ControlToolName],
  });

beforeEach(() => {
  useMcpServerRuntimeStore.setState({ approvals: [], secretPrompts: [], activity: [] });
  useCollectionStore.setState({ collections: [collection], activeCollectionId: null });
  useEnvironmentStore.setState({ environments: [environment], activeEnvironmentId: null });
  const consent = setEnvironmentExecutable(
    setEnvironmentConsent(
      setCollectionConsent(DEFAULT_MCP_SERVER_SETTINGS.consent, 'c', 'full'),
      'e',
      'edit'
    ),
    'e',
    true
  );
  useSettingsStore.getState().updateSettings({
    mcpServer: { ...DEFAULT_MCP_SERVER_SETTINGS, enabled: true, consent },
  });
});

const asking = CONTROL_TOOLS.filter(({ tier }) => tier !== 'read' && tier !== 'ui');

it.each(asking.map(({ name }) => name))('%s keeps written text inside its lines', async (tool) => {
  const pending = start(tool);
  await vi.waitFor(() => {
    const { approvals, secretPrompts } = useMcpServerRuntimeStore.getState();
    expect(approvals.length + secretPrompts.length).toBe(1);
  });
  const { approvals, secretPrompts } = useMcpServerRuntimeStore.getState();
  const [card] = approvals;
  const [prompt] = secretPrompts;
  const texts = card
    ? [card.title, ...card.details]
    : [prompt?.key ?? '', prompt?.environmentName ?? '', prompt?.reason ?? ''];
  if (tool !== 'set_active_environment') expect(texts.join()).toContain('\\u{202e}');
  for (const text of texts) {
    const [first, ...below] = text.split('\n');
    expect(first).not.toMatch(/^(Auth: none|No scripts)./);
    for (const line of below) expect(line).toMatch(/^ {2}/);
    expect(text).not.toMatch(/[\r\u2028\u202e\u00a0]/);
  }
  if (card) settleApproval(card.callId, 'denied');
  else useMcpServerRuntimeStore.setState({ secretPrompts: [] });
  if (card) expect((await pending).ok).toBe(false);
});

it('refuses an approved edit when a line of its card changed meanwhile', async () => {
  const pending = start('set_environment_variable');
  await vi.waitFor(() => expect(useMcpServerRuntimeStore.getState().approvals).toHaveLength(1));
  const card = useMcpServerRuntimeStore.getState().approvals[0]!;
  expect(card.details.join('\n')).toMatch(
    /Sends bearer credentials, .* to https:\/\/other\.test\n/
  );
  // The environment is untouched, but another credential would now move with it.
  useCollectionStore.setState({ collections: [{ ...collection, items: [] }] });
  settleApproval(card.callId, 'approved');
  const result = await pending;
  expect(!result.ok && result.error).toMatch(/modified while it waited for approval/);
  expect(useEnvironmentStore.getState().environments[0]?.variables[0]?.value).toBe(
    'https://api.test'
  );
});
