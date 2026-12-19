import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ArazzoExecutionResult } from '@shared/arazzo/executor';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type ArazzoStoredDocument, useArazzoWorkflowStore } from '@/store/useArazzoWorkflowStore';
import { parseArazzoImport } from '../../lib/arazzoIO';
import { ArazzoWorkflowList, occurrenceKeys, parseServerLines } from '../ArazzoWorkflowList';

const env = vi.hoisted(() => ({
  messageSteps: false,
  hook: {
    isRunning: false,
    result: null as unknown,
    run: vi.fn(async () => undefined),
    stop: vi.fn(),
  },
  removeSecret: vi.fn(async (_key: string) => undefined),
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

vi.mock('@/lib/shared/capabilityHere', () => ({ hasCapability: () => env.messageSteps }));
vi.mock('../../hooks/useArazzoWorkflowExecution', () => ({
  useArazzoWorkflowExecution: () => env.hook,
}));
vi.mock('@/lib/shared/broker-secrets', () => ({
  putBrokerSecret: vi.fn(async () => undefined),
  removeBrokerSecret: (key: string) => env.removeSecret(key),
  copyBrokerSecret: vi.fn(async () => true),
}));
vi.mock('sonner', () => ({ toast: env.toast }));

const FIXTURES = join(__dirname, '../../../../../shared/arazzo/__tests__/fixtures');
const file = (name: string) => ({ name, text: readFileSync(join(FIXTURES, name), 'utf8') });

const MINI = `arazzo: 1.1.0
info: { title: Mini, version: 1.0.0 }
sourceDescriptions:
  - name: api
    url: ./api.openapi.yaml
    type: openapi
workflows:
  - workflowId: ping
    steps:
      - stepId: get
        operationId: getPing
`;

function imported(files: { name: string; text: string }[]): ArazzoStoredDocument {
  const result = parseArazzoImport(files, 'c1');
  if (!result.ok) throw new Error(result.error);
  return result.stored;
}

const complete = () =>
  imported([
    file('cross-protocol.arazzo.yaml'),
    file('shop.openapi.yaml'),
    file('shop-events.asyncapi.yaml'),
  ]);

function show(...documents: ArazzoStoredDocument[]) {
  useArazzoWorkflowStore.setState({ documents });
  return render(<ArazzoWorkflowList collectionId="c1" />);
}

async function openMenu(user: ReturnType<typeof userEvent.setup>, title: string, item: RegExp) {
  await user.click(screen.getByRole('button', { name: `Arazzo actions for ${title}` }));
  await user.click(await screen.findByRole('menuitem', { name: item }));
}

beforeEach(() => {
  env.messageSteps = false;
  env.hook.isRunning = false;
  env.hook.result = null;
  env.hook.run.mockClear();
  env.hook.stop.mockClear();
  env.removeSecret.mockClear();
  for (const fn of Object.values(env.toast)) fn.mockClear();
  useArazzoWorkflowStore.setState({ documents: [] });
});

describe('ArazzoWorkflowList helpers', () => {
  it('numbers repeated keys so each list entry stays unique', () => {
    expect(occurrenceKeys(['a', 'b', 'a'], (item) => item)).toEqual([
      ['a#0', 'a'],
      ['b#0', 'b'],
      ['a#1', 'a'],
    ]);
  });

  it('parses name=url server lines and refuses malformed ones', () => {
    expect(parseServerLines(' api = https://a.test/v1?x=1 \n\n  other=http://b \n')).toEqual({
      api: 'https://a.test/v1?x=1',
      other: 'http://b',
    });
    expect(() => parseServerLines('=https://a.test')).toThrow(
      'Server override "=https://a.test" must look like name=url.'
    );
    expect(() => parseServerLines('no-equals')).toThrow('must look like name=url');
  });
});

describe('ArazzoWorkflowList', () => {
  it('renders nothing for a collection without Arazzo documents', () => {
    useArazzoWorkflowStore.setState({ documents: [{ ...complete(), collectionId: 'other' }] });
    const { container } = render(<ArazzoWorkflowList collectionId="c1" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('summarises each document: workflow count and issue counts', () => {
    const mini = imported([{ name: 'mini.arazzo.yaml', text: MINI }]);
    const untitled = { ...complete(), id: 'untitled', fileName: 'shop.arazzo.yaml' };
    untitled.document = { ...untitled.document, info: undefined as never };
    show(
      complete(),
      mini,
      imported([file('pet-coupons.arazzo.yaml')]),
      imported([file('cross-protocol.arazzo.yaml')]),
      untitled
    );
    expect(screen.getByText('Arazzo')).toBeInTheDocument();
    const [clean, missingSources] = screen.getAllByText(
      'Order to shipment across HTTP, Kafka and MQTT'
    );
    expect(clean?.nextSibling).toHaveTextContent(/^Arazzo 1\.1\.0 · 1 workflow$/);
    expect(missingSources?.nextSibling).toHaveTextContent('1 workflow · 3 errors, 2 warnings');
    expect(screen.getByText('Mini').nextSibling).toHaveTextContent(
      '1 workflow · 1 error, 1 warning'
    );
    expect(screen.getByText('Petstore - Apply Coupons').nextSibling).toHaveTextContent(
      '3 workflows · 4 errors, 1 warning'
    );
    // A document without info is listed by its file name.
    expect(screen.getByText('shop.arazzo.yaml')).toBeInTheDocument();
  });

  it('shows validation issues by severity, and none for a clean document', async () => {
    const user = userEvent.setup();
    show(imported([{ name: 'mini.arazzo.yaml', text: MINI }]), complete());

    await openMenu(user, 'Mini', /Validation issues/);
    const dialog = await screen.findByRole('dialog', { name: 'Validation: Mini' });
    const items = within(within(dialog).getByRole('list', { name: 'Arazzo issues' })).getAllByRole(
      'listitem'
    );
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('Warning · source-not-imported/sourceDescriptions/0');
    expect(items[1]).toHaveTextContent('Error · unresolved-operation · ping');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const title = 'Order to shipment across HTTP, Kafka and MQTT';
    await openMenu(user, title, /Validation issues/);
    const clean = await screen.findByRole('dialog', { name: `Validation: ${title}` });
    expect(within(clean).getByText('No issues.')).toBeInTheDocument();
  });

  it('titles the issues dialog by file name when the document has no info', async () => {
    const user = userEvent.setup();
    const stored = { ...complete(), fileName: 'plain.yaml' };
    stored.document = { ...stored.document, info: undefined as never };
    show(stored);
    await openMenu(user, 'plain.yaml', /Validation issues/);
    expect(
      await screen.findByRole('dialog', { name: 'Validation: plain.yaml' })
    ).toBeInTheDocument();
  });

  it('exports the document as YAML and JSON files', async () => {
    const user = userEvent.setup();
    const createObjectURL = vi.fn((_blob: Blob) => 'blob:arazzo');
    const revokeObjectURL = vi.fn();
    const original = { createObjectURL: URL.createObjectURL, revokeObjectURL: URL.revokeObjectURL };
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      show(imported([{ name: 'mini.arazzo.yaml', text: MINI }]));
      await openMenu(user, 'Mini', /Export Arazzo YAML/);
      await openMenu(user, 'Mini', /Export Arazzo JSON/);
      const blobs = createObjectURL.mock.calls.map(([blob]) => blob);
      expect(blobs.map((blob) => blob.type)).toEqual(['application/yaml', 'application/json']);
      expect(JSON.parse(await (blobs[1] as Blob).text())).toMatchObject({ arazzo: '1.1.0' });
      const anchors = click.mock.instances as unknown as HTMLAnchorElement[];
      expect(anchors.map((a) => a.download)).toEqual(['mini.arazzo.yaml', 'mini.arazzo.json']);
      expect(revokeObjectURL).toHaveBeenCalledTimes(2);
    } finally {
      click.mockRestore();
      Object.assign(URL, original);
    }
  });

  it('deletes a document after confirmation, keeping it on cancel', async () => {
    const user = userEvent.setup();
    show(imported([{ name: 'mini.arazzo.yaml', text: MINI }]));

    await openMenu(user, 'Mini', /Delete/);
    let confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent('“Mini” will be permanently deleted.');
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(useArazzoWorkflowStore.getState().documents).toHaveLength(1);

    await openMenu(user, 'Mini', /Delete/);
    confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));
    expect(useArazzoWorkflowStore.getState().documents).toEqual([]);
    expect(env.toast.success).toHaveBeenCalledWith('Arazzo description deleted');
    // Web has no stored broker passwords to remove.
    expect(env.removeSecret).not.toHaveBeenCalled();
  });

  it('on desktop, offers broker logins and deletes stored passwords with the document', async () => {
    env.messageSteps = true;
    const user = userEvent.setup();
    const stored = {
      ...complete(),
      fileName: 'shop.yaml',
      brokerLogins: { 'shopEvents.kafka': { username: 'svc', hasPassword: true } },
    };
    stored.document = { ...stored.document, info: undefined as never };
    show(stored);

    await openMenu(user, 'shop.yaml', /Broker logins/);
    const logins = await screen.findByRole('dialog', { name: 'Broker logins' });
    expect(within(logins).getByText('shopEvents.kafka')).toBeInTheDocument();
    await user.click(within(logins).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await openMenu(user, 'shop.yaml', /Delete/);
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent('“shop.yaml” will be permanently deleted.');
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));
    await waitFor(() =>
      expect(env.removeSecret).toHaveBeenCalledWith(`arazzo:${stored.id}:shopEvents.kafka:password`)
    );
    expect(useArazzoWorkflowStore.getState().documents).toEqual([]);
  });

  it('hides broker logins on web', async () => {
    const user = userEvent.setup();
    show(complete());
    await user.click(
      screen.getByRole('button', {
        name: 'Arazzo actions for Order to shipment across HTTP, Kafka and MQTT',
      })
    );
    await screen.findByRole('menuitem', { name: /Validation issues/ });
    expect(screen.queryByRole('menuitem', { name: /Broker logins/ })).toBeNull();
  });
});

describe('ArazzoWorkflowList run dialog', () => {
  const title = 'Petstore - Apply Coupons';
  const openRun = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole('button', { name: `Run Arazzo workflows in ${title}` }));
    return screen.findByRole('dialog', { name: 'Run Arazzo workflow' });
  };

  it('runs the chosen workflow with JSON inputs and server overrides', async () => {
    const user = userEvent.setup();
    const stored = imported([file('pet-coupons.arazzo.yaml')]);
    show(stored);
    const dialog = await openRun(user);
    expect(dialog).toHaveTextContent('Kafka, MQTT and SSE steps run in the desktop app');
    await user.selectOptions(within(dialog).getByRole('combobox'), 'place-order');
    const [inputs, servers] = within(dialog).getAllByRole('textbox') as HTMLTextAreaElement[];
    await user.clear(inputs as HTMLTextAreaElement);
    await user.type(inputs as HTMLTextAreaElement, '{{"pet":1}');
    await user.type(servers as HTMLTextAreaElement, 'pet-coupons=https://staging.test');
    await user.click(within(dialog).getByRole('button', { name: 'Run' }));
    expect(env.hook.run).toHaveBeenCalledWith({
      stored,
      workflowId: 'place-order',
      inputs: { pet: 1 },
      serverOverrides: { 'pet-coupons': 'https://staging.test' },
    });
  });

  it('treats empty inputs as {} and refuses non-object inputs and bad server lines', async () => {
    const user = userEvent.setup();
    show(imported([file('pet-coupons.arazzo.yaml')]));
    const dialog = await openRun(user);
    const [inputs, servers] = within(dialog).getAllByRole('textbox') as HTMLTextAreaElement[];
    const run = within(dialog).getByRole('button', { name: 'Run' });

    await user.clear(inputs as HTMLTextAreaElement);
    await user.click(run);
    expect(env.hook.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ workflowId: 'apply-coupon', inputs: {}, serverOverrides: {} })
    );

    await user.type(inputs as HTMLTextAreaElement, '[[1]');
    await user.click(run);
    expect(within(dialog).getByText('Inputs must be a JSON object.')).toBeInTheDocument();

    await user.clear(inputs as HTMLTextAreaElement);
    await user.type(inputs as HTMLTextAreaElement, 'null');
    await user.click(run);
    expect(within(dialog).getByText('Inputs must be a JSON object.')).toBeInTheDocument();

    await user.clear(inputs as HTMLTextAreaElement);
    await user.type(inputs as HTMLTextAreaElement, '{{');
    await user.click(run);
    expect(within(dialog).queryByText('Inputs must be a JSON object.')).toBeNull();
    expect(within(dialog).getByText(/in JSON/)).toBeInTheDocument();

    await user.clear(inputs as HTMLTextAreaElement);
    await user.type(servers as HTMLTextAreaElement, 'oops');
    await user.click(run);
    expect(within(dialog).getByText(/must look like name=url/)).toBeInTheDocument();
    expect(env.hook.run).toHaveBeenCalledTimes(1);

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('describes desktop message steps and disables Run without a workflow', async () => {
    env.messageSteps = true;
    const user = userEvent.setup();
    const stored = imported([file('pet-coupons.arazzo.yaml')]);
    stored.document = { ...stored.document, workflows: [] };
    show(stored);
    const dialog = await openRun(user);
    expect(dialog).toHaveTextContent('HTTP, Kafka, MQTT and SSE steps run here');
    expect(within(dialog).getByRole('button', { name: 'Run' })).toBeDisabled();
  });

  it('shows Stop while running and the step-by-step result', async () => {
    env.hook.isRunning = true;
    env.hook.result = {
      workflowId: 'apply-coupon',
      status: 'failed',
      error: 'step find-coupons failed',
      outputs: { orderId: 'o-1' },
      steps: [
        {
          workflowId: 'apply-coupon',
          stepId: 'find-pet',
          kind: 'http',
          status: 'success',
          depth: 0,
          response: { statusCode: 200, headers: {}, body: '[]' },
        },
        {
          workflowId: 'apply-coupon',
          stepId: 'find-pet',
          kind: 'http',
          status: 'success',
          depth: 1,
        },
        {
          workflowId: 'apply-coupon',
          stepId: 'find-coupons',
          kind: 'http',
          status: 'failed',
          depth: 0,
          error: 'HTTP 500',
        },
      ],
    } as unknown as ArazzoExecutionResult;
    const user = userEvent.setup();
    show(imported([file('pet-coupons.arazzo.yaml')]));
    const dialog = await openRun(user);

    const result = within(dialog).getByRole('region', { name: 'Arazzo run result' });
    expect(result).toHaveTextContent('apply-coupon: failed — step find-coupons failed');
    const steps = within(result).getAllByRole('listitem');
    expect(steps.map((step) => step.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      '✓ apply-coupon/find-pet [http] 200',
      '✓ apply-coupon/find-pet [http]',
      '✗ apply-coupon/find-coupons [http] — HTTP 500',
    ]);
    expect(result).toHaveTextContent('"orderId": "o-1"');
    expect(within(dialog).getByRole('button', { name: 'Run' })).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: 'Stop' }));
    expect(env.hook.stop).toHaveBeenCalled();
  });

  it('shows a successful result without outputs', async () => {
    env.hook.result = {
      workflowId: 'apply-coupon',
      status: 'success',
      outputs: {},
      steps: [],
    } as unknown as ArazzoExecutionResult;
    const user = userEvent.setup();
    show(imported([file('pet-coupons.arazzo.yaml')]));
    const dialog = await openRun(user);
    const result = within(dialog).getByRole('region', { name: 'Arazzo run result' });
    expect(result).toHaveTextContent(/^apply-coupon: success$/);
    expect(result.querySelector('pre')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Stop' })).toBeNull();
  });
});
