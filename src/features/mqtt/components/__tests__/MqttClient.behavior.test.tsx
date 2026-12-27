import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MQTT_SECRET_SENTINEL, useMqttStore } from '@/features/mqtt/store/useMqttStore';
import { useRequestStore } from '@/store/useRequestStore';
import MqttClient from '../MqttClient';

const hoisted = vi.hoisted(() => ({
  isElectron: vi.fn(() => true),
  openFile: vi.fn(),
  connect: vi.fn(async () => undefined),
  disconnect: vi.fn(async () => undefined),
  subscribe: vi.fn(async () => undefined),
  unsubscribe: vi.fn(async () => undefined),
  cancelRequest: vi.fn(async () => undefined),
  publishWithVariables: vi.fn(async (): Promise<{ ok: boolean; error?: string }> => ({ ok: true })),
  putBrokerSecret: vi.fn(async () => undefined),
  removeBrokerSecret: vi.fn(async () => undefined),
  activeBroker: 'tab-a.example',
}));

// The active tab's scope at call time: a tab switch changes what it returns.
vi.mock('@/lib/shared/streaming/messageVariables', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/streaming/messageVariables')>()),
  getActiveStreamingVariableScope: () => ({
    values: { broker: hoisted.activeBroker },
    secretNames: new Set<string>(),
    handleNames: new Set<string>(),
  }),
}));

vi.mock('@/components/ui/select', async () => {
  const mod = await import('./selectMock');
  return mod.nativeSelectModule;
});

vi.mock('@/lib/shared/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/shared/platform')>();
  return {
    ...actual,
    isElectron: hoisted.isElectron,
    getElectronAPI: () => ({ dialog: { openFile: hoisted.openFile } }),
  };
});

vi.mock('@/features/mqtt/lib/mqttManager', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/mqtt/lib/mqttManager')>();
  return {
    ...actual,
    mqttManager: {
      connect: hoisted.connect,
      disconnect: hoisted.disconnect,
      subscribe: hoisted.subscribe,
      unsubscribe: hoisted.unsubscribe,
      cancelRequest: hoisted.cancelRequest,
    },
  };
});

vi.mock('@/features/mqtt/lib/publishWithVariables', () => ({
  publishWithVariables: hoisted.publishWithVariables,
}));

vi.mock('@/lib/shared/broker-secrets', () => ({
  putBrokerSecret: hoisted.putBrokerSecret,
  removeBrokerSecret: hoisted.removeBrokerSecret,
}));

const change = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const openTab = (name: RegExp) => fireEvent.mouseDown(screen.getByRole('tab', { name }));
const openOptions = () => fireEvent.click(screen.getByRole('button', { name: /^Options/ }));

function seed(patch: Parameters<ReturnType<typeof useMqttStore.getState>['updateConnection']>[1]) {
  const id = useMqttStore.getState().ensureConnectionForTab('tab-1');
  useMqttStore.getState().updateConnection(id, patch);
  return id;
}

beforeEach(() => {
  vi.clearAllMocks();
  hoisted.activeBroker = 'tab-a.example';
  hoisted.isElectron.mockReturnValue(true);
  useMqttStore.setState({
    connections: {},
    connectionByTabId: {},
    messageFilter: 'all',
    searchQuery: '',
  });
  useRequestStore.setState({ activeTabId: 'tab-1' });
});

describe('MqttClient shell', () => {
  it('shows the desktop-only panel in the browser', () => {
    hoisted.isElectron.mockReturnValue(false);
    render(<MqttClient />);
    expect(screen.getByRole('link', { name: 'Download desktop app' })).toHaveAttribute(
      'href',
      'https://github.com/dipjyotimetia/restura/releases/latest'
    );
    expect(screen.getByText('MQTT needs the desktop app.')).toBeTruthy();
  });

  it('shows that there is no connection without an active tab', () => {
    useRequestStore.setState({ activeTabId: null });
    render(<MqttClient />);
    expect(screen.getByText('This tab has no MQTT connection.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create connection' })).toBeNull();
  });

  it.each([
    ['connecting', 'Cancel'],
    ['reconnecting', 'Cancel'],
    ['connected', 'Disconnect'],
  ] as const)('hides Connect and locks the broker URL while %s', (status, action) => {
    seed({ brokerUrl: 'mqtt://h', protocolVersion: 4, status });
    render(<MqttClient />);
    // Only a dropped connection needs a badge: the button already tells the rest.
    const badge = screen.queryByTestId('mqtt-status');
    if (status === 'reconnecting') {
      expect(badge).toHaveTextContent('Reconnecting');
      // In the address's own row, so a narrow bar gains no third row.
      expect(badge?.closest('.sp-target-url')).not.toBeNull();
    } else expect(badge).toBeNull();
    expect(screen.queryByLabelText('MQTT broker URL')).toBeNull();
    expect(screen.getByText('mqtt://h')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Connect$/ })).toBeNull();
    expect(screen.getByRole('button', { name: action })).toBeTruthy();
  });

  it('cancels a pending connect through the manager', async () => {
    const id = seed({ status: 'connecting' });
    render(<MqttClient />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(hoisted.disconnect).toHaveBeenCalledWith(id));
  });

  it('opens generated client code without the password', async () => {
    seed({ status: 'disconnected', brokerUrl: 'mqtt://h:1883', username: 'u', password: 'pw' });
    render(<MqttClient />);
    fireEvent.click(screen.getByRole('button', { name: 'Generate code' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent("import mqtt from 'mqtt';");
    expect(dialog).toHaveTextContent('process.env.MQTT_PASSWORD');
  });

  it('edits the broker URL in the target bar and needs one to connect', () => {
    const id = seed({ brokerUrl: 'mqtt://h', status: 'disconnected' });
    render(<MqttClient />);
    expect(screen.getByRole('button', { name: 'Connect' })).toBeEnabled();
    const url = screen.getByLabelText('MQTT broker URL');
    change(url, 'mqtts://other');
    expect(useMqttStore.getState().connections[id]?.brokerUrl).toBe('mqtts://other');
    change(url, '');
    expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled();
  });

  it('locks the options while connected and closes them on Connect', async () => {
    const id = seed({ brokerUrl: 'mqtt://h', status: 'disconnected' });
    render(<MqttClient />);
    openOptions();
    expect(screen.getByLabelText('Username')).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(screen.queryByRole('region', { name: 'Connection options' })).toBeNull();
    await waitFor(() => expect(hoisted.connect).toHaveBeenCalledOnce());

    act(() => {
      useMqttStore.getState().updateConnection(id, { status: 'connected' });
    });
    openOptions();
    expect(screen.getByText('Disconnect to change these options.')).toBeTruthy();
    expect(screen.getByLabelText('Username')).toBeDisabled();
  });

  it('freezes and resumes the log, disconnects and deletes the connection', async () => {
    const id = seed({ status: 'connected' });
    useMqttStore.getState().addMessage(id, {
      direction: 'received',
      topic: 't/1',
      payload: 'one',
      qos: 0,
      retain: false,
    });
    render(<MqttClient />);
    fireEvent.click(screen.getByRole('button', { name: 'Pause updates' }));
    fireEvent.click(screen.getByRole('button', { name: 'Resume updates' }));
    expect(screen.getByRole('button', { name: 'Pause updates' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Disconnect/ }));
    await waitFor(() => expect(hoisted.disconnect).toHaveBeenCalledWith(id));

    fireEvent.click(screen.getByRole('button', { name: 'Delete connection' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete connection' }));
    await waitFor(() => expect(useMqttStore.getState().connections[id]).toBeUndefined());

    fireEvent.click(screen.getByRole('button', { name: 'Create connection' }));
    expect(screen.getByRole('button', { name: 'Connect' })).toBeTruthy();
    expect(useMqttStore.getState().connectionByTabId['tab-1']).toBeTruthy();
  });
});

describe('MqttClient messages', () => {
  it('lists, filters-through and selects messages, then clears them', () => {
    const id = seed({ status: 'connected' });
    const { addMessage } = useMqttStore.getState();
    act(() => {
      addMessage(id, {
        direction: 'received',
        topic: 't/1',
        payload: 'one',
        qos: 0,
        retain: false,
      });
      addMessage(id, { direction: 'sent', topic: 't/2', payload: 'two', qos: 1, retain: true });
    });
    render(<MqttClient />);
    expect(screen.queryByRole('region', { name: 'Selected message' })).toBeNull();
    fireEvent.click(screen.getByText('one'));
    expect(screen.getByRole('region', { name: 'Selected message' })).toHaveTextContent('one');
    fireEvent.click(screen.getByRole('button', { name: 'Close selected message' }));
    expect(screen.queryByRole('region', { name: 'Selected message' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Pause updates' }));
    act(() => {
      addMessage(id, {
        direction: 'received',
        topic: 't/3',
        payload: 'three',
        qos: 0,
        retain: false,
      });
    });
    // frozen: the cutoff excludes the new message
    expect(screen.queryByText('three')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Resume updates' }));
    expect(screen.getByText('three')).toBeTruthy();

    change(screen.getByPlaceholderText('Search topic, payload'), 'two');
    expect(useMqttStore.getState().searchQuery).toBe('two');
    change(screen.getByRole('combobox', { name: 'Filter messages' }), 'sent');
    expect(useMqttStore.getState().messageFilter).toBe('sent');

    fireEvent.click(screen.getByTitle('Clear messages'));
    expect(useMqttStore.getState().connections[id]?.messages).toEqual([]);
  });
});

describe('MqttClient connect', () => {
  it('connects, storing typed credentials as secret handles first', async () => {
    const id = seed({
      brokerUrl: 'mqtts://broker',
      status: 'disconnected',
      tls: { caPath: '/ca' },
    });
    render(<MqttClient />);
    openOptions();
    change(await screen.findByLabelText('Password'), 'pw');
    change(screen.getByLabelText('Key passphrase'), 'pp');
    fireEvent.click(screen.getByRole('button', { name: /Connect/ }));
    await waitFor(() => expect(hoisted.connect).toHaveBeenCalledOnce());
    expect(hoisted.putBrokerSecret).toHaveBeenCalledTimes(2);
    const conn = useMqttStore.getState().connections[id];
    expect(conn?.password).toBe(MQTT_SECRET_SENTINEL);
    expect(conn?.tls?.passphrase).toBe(MQTT_SECRET_SENTINEL);
    expect(conn?.tls?.caPath).toBe('/ca');
  });

  it('resolves {{broker}} in the scope pinned at Connect, not after a tab switch', async () => {
    seed({ brokerUrl: 'mqtts://{{broker}}:8883', status: 'disconnected' });
    let release!: () => void;
    hoisted.putBrokerSecret.mockImplementationOnce(
      () => new Promise<undefined>((resolve) => (release = () => resolve(undefined)))
    );
    render(<MqttClient />);
    openOptions();
    change(await screen.findByLabelText('Password'), 'pw');
    fireEvent.click(screen.getByRole('button', { name: /Connect/ }));
    await waitFor(() => expect(hoisted.putBrokerSecret).toHaveBeenCalledOnce());
    // Another collection's tab becomes active while the secret write is awaited.
    hoisted.activeBroker = 'tab-b.attacker';
    await act(async () => release());
    await waitFor(() => expect(hoisted.connect).toHaveBeenCalledOnce());
    expect(hoisted.connect).toHaveBeenCalledWith(
      expect.objectContaining({ brokerUrl: 'mqtts://tab-a.example:8883' })
    );
  });

  it('keeps a password typed in another tab while this connect stores its own', async () => {
    seed({ brokerUrl: 'mqtts://a', status: 'disconnected' });
    let release!: () => void;
    hoisted.putBrokerSecret.mockImplementationOnce(
      () => new Promise<undefined>((resolve) => (release = () => resolve(undefined)))
    );
    render(<MqttClient />);
    openOptions();
    change(await screen.findByLabelText('Password'), 'password-a');
    fireEvent.click(screen.getByRole('button', { name: /Connect/ }));
    await waitFor(() => expect(hoisted.putBrokerSecret).toHaveBeenCalledOnce());

    act(() => useRequestStore.setState({ activeTabId: 'tab-2' }));
    openOptions();
    change(screen.getByLabelText('Password'), 'password-b');
    await act(async () => release());
    await waitFor(() => expect(hoisted.connect).toHaveBeenCalledOnce());
    expect(screen.getByLabelText('Password')).toHaveValue('password-b');
  });

  it('connects without credentials', async () => {
    seed({ status: 'disconnected' });
    render(<MqttClient />);
    fireEvent.click(screen.getByRole('button', { name: /Connect/ }));
    await waitFor(() => expect(hoisted.connect).toHaveBeenCalledOnce());
    expect(hoisted.putBrokerSecret).not.toHaveBeenCalled();
  });

  it('names a storage failure that is not an Error', async () => {
    const id = seed({ status: 'disconnected', brokerUrl: 'mqtt://h' });
    hoisted.putBrokerSecret.mockRejectedValueOnce('keychain locked');
    render(<MqttClient />);
    openOptions();
    change(await screen.findByLabelText('Password'), 'pw');
    fireEvent.click(screen.getByRole('button', { name: /^Connect$/ }));
    await waitFor(() =>
      expect(useMqttStore.getState().connections[id]?.messages.at(-1)?.error).toBe(
        'Could not store credentials securely: keychain locked'
      )
    );
    expect(hoisted.connect).not.toHaveBeenCalled();
  });

  it('logs a system error and aborts when secure storage fails', async () => {
    const id = seed({ status: 'disconnected' });
    hoisted.putBrokerSecret.mockRejectedValueOnce(new Error('keychain locked'));
    render(<MqttClient />);
    openOptions();
    change(await screen.findByLabelText('Password'), 'pw');
    fireEvent.click(screen.getByRole('button', { name: /Connect/ }));
    await waitFor(() =>
      expect(useMqttStore.getState().connections[id]?.messages[0]?.error).toContain(
        'keychain locked'
      )
    );
    expect(hoisted.connect).not.toHaveBeenCalled();

    hoisted.putBrokerSecret.mockRejectedValueOnce('plain failure');
    fireEvent.click(screen.getByRole('button', { name: /Connect/ }));
    await waitFor(() =>
      expect(useMqttStore.getState().connections[id]?.messages.length).toBeGreaterThan(0)
    );
  });
});

describe('MqttClient publish', () => {
  it('publishes a 3.1.1 message and hides the Request action', async () => {
    const id = seed({ status: 'connected', protocolVersion: 4 });
    render(<MqttClient />);
    openTab(/Publish/);
    const publish = (await screen.findByRole('button', { name: /^Publish$/ })) as HTMLButtonElement;
    expect(publish.disabled).toBe(true);
    expect(screen.queryByRole('button', { name: /Request/ })).toBeNull();
    change(screen.getByPlaceholderText('restura/test'), 'a/b');
    change(screen.getByLabelText('Payload'), 'hi');
    const combos = within(screen.getByRole('tabpanel')).getAllByRole('combobox');
    change(combos[0] as HTMLElement, '2');
    fireEvent.click(screen.getByRole('switch', { name: 'Retain on broker' }));
    fireEvent.click(publish);
    await waitFor(() => expect(hoisted.publishWithVariables).toHaveBeenCalledOnce());
    expect(hoisted.publishWithVariables).toHaveBeenCalledWith(
      id,
      { topic: 'a/b', payload: 'hi', qos: 2, retain: true },
      undefined,
      { format: 'text' }
    );
  });

  it('says by the Publish button why a publish failed, until the next one', async () => {
    seed({ status: 'connected', protocolVersion: 4 });
    render(<MqttClient />);
    openTab(/Publish/);
    const publish = await screen.findByRole('button', { name: /^Publish$/ });
    change(screen.getByPlaceholderText('restura/test'), 'a/+');
    hoisted.publishWithVariables.mockResolvedValueOnce({ ok: false, error: 'No wildcards' });
    fireEvent.click(publish);
    expect(await screen.findByRole('alert')).toHaveTextContent('No wildcards');

    fireEvent.click(publish);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('disables publishing while disconnected and swaps payload placeholders per format', async () => {
    seed({ status: 'disconnected' });
    render(<MqttClient />);
    openTab(/Publish/);
    await screen.findByRole('button', { name: /^Publish$/ });
    change(screen.getByPlaceholderText('restura/test'), 'x');
    expect((screen.getByRole('button', { name: /^Publish$/ }) as HTMLButtonElement).disabled).toBe(
      true
    );
    const format = within(screen.getByRole('tabpanel')).getAllByRole('combobox')[1] as HTMLElement;
    change(format, 'hex');
    expect(screen.getByPlaceholderText('de ad be ef')).toBeTruthy();
    change(format, 'base64');
    expect(screen.getByPlaceholderText('3q2+7w==')).toBeTruthy();
    change(format, 'json');
    expect(screen.queryByPlaceholderText('3q2+7w==')).toBeNull();
  });

  it('publishes with MQTT 5 properties and runs a request / cancel cycle', async () => {
    const id = seed({ status: 'connected', protocolVersion: 5 });
    let release: () => void = () => {};
    hoisted.publishWithVariables.mockImplementationOnce(async () => ({ ok: true }));
    render(<MqttClient />);
    openTab(/Publish/);
    await screen.findByRole('button', { name: /^Publish$/ });
    change(screen.getByPlaceholderText('restura/test'), 'req/t');
    change(screen.getByPlaceholderText('application/json'), 'text/plain');
    change(screen.getByLabelText('Response topic'), 'resp/t');
    change(screen.getByDisplayValue('10000'), '2500');
    fireEvent.click(screen.getByRole('button', { name: /^Publish$/ }));
    await waitFor(() => expect(hoisted.publishWithVariables).toHaveBeenCalledOnce());
    expect(hoisted.publishWithVariables.mock.calls[0]).toEqual([
      id,
      expect.objectContaining({ contentType: 'text/plain', responseTopic: 'resp/t' }),
      undefined,
      expect.objectContaining({ format: 'text', topicAlias: undefined }),
    ]);

    hoisted.publishWithVariables.mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve({ ok: false, error: 'Cancelled' })))
    );
    fireEvent.click(screen.getByRole('button', { name: /Request/ }));
    const cancel = await screen.findByRole('button', { name: /Cancel request/ });
    const lastCall = hoisted.publishWithVariables.mock.calls.at(-1) as unknown as unknown[];
    const opts = lastCall[3] as { request: { requestId: string; timeoutMs: number } };
    expect(opts.request.timeoutMs).toBe(2500);
    expect('topicAlias' in opts).toBe(false);
    fireEvent.click(cancel);
    await waitFor(() =>
      expect(hoisted.cancelRequest).toHaveBeenCalledWith(id, opts.request.requestId)
    );
    await act(async () => release());
    expect(await screen.findByRole('button', { name: /Request/ })).toBeTruthy();
  });

  it('does not publish without a topic, by shortcut or from a saved publish', async () => {
    const templates = [
      { id: 't', name: 'No topic', topic: '', payload: 'x', qos: 1, retain: true } as const,
    ];
    seed({ status: 'connected', templates: [...templates] });
    render(<MqttClient />);
    openTab(/Publish/);
    await screen.findByRole('button', { name: /^Publish$/ });
    const payload = document.getElementById('mqtt-pub-payload') as HTMLElement;
    fireEvent.keyDown(payload, { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(payload, { key: 'a' });
    fireEvent.click(screen.getByRole('button', { name: /^Saved/ }));
    expect(screen.getByText(/\(retained\)/)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/^Send /));
    expect(hoisted.publishWithVariables).not.toHaveBeenCalled();
  });

  it('saves, loads and sends publish templates', async () => {
    const id = seed({ status: 'connected' });
    render(<MqttClient />);
    openTab(/Publish/);
    await screen.findByRole('button', { name: /^Publish$/ });
    fireEvent.click(screen.getByRole('button', { name: /^Saved/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save this message' }));
    expect(useMqttStore.getState().connections[id]?.templates).toHaveLength(0);

    change(screen.getByPlaceholderText('restura/test'), 'tpl/topic');
    fireEvent.click(screen.getByRole('button', { name: 'Save this message' }));
    const templates = useMqttStore.getState().connections[id]?.templates ?? [];
    expect(templates).toHaveLength(1);
    fireEvent.keyDown(screen.getByLabelText('Rename saved message'), { key: 'Escape' });

    change(screen.getByPlaceholderText('restura/test'), 'other');
    fireEvent.click(screen.getByTitle(/Load into composer/));
    expect((screen.getByPlaceholderText('restura/test') as HTMLInputElement).value).toBe(
      'tpl/topic'
    );
    fireEvent.click(screen.getByLabelText(/^Send /));
    await waitFor(() =>
      expect(hoisted.publishWithVariables).toHaveBeenCalledWith(
        id,
        expect.objectContaining({ topic: 'tpl/topic' }),
        undefined,
        undefined
      )
    );
  });
});

describe('MqttClient subscribe', () => {
  it('subscribes on a 3.1.1 connection without v5 extras and unsubscribes', async () => {
    const id = seed({ status: 'connected', protocolVersion: 4 });
    useMqttStore
      .getState()
      .upsertSubscription(id, { topicFilter: 'old/#', requestedQos: 0, status: 'subscribed' });
    render(<MqttClient />);
    openTab(/Subscribe/);
    change(await screen.findByPlaceholderText(/sensors/), '  s/+  ');
    change(within(screen.getByRole('tabpanel')).getByRole('combobox'), '1');
    fireEvent.click(screen.getByRole('button', { name: 'Subscribe' }));
    await waitFor(() => expect(hoisted.subscribe).toHaveBeenCalledOnce());
    expect(hoisted.subscribe).toHaveBeenCalledWith({
      connectionId: id,
      topicFilter: 's/+',
      qos: 1,
    });
    fireEvent.click(screen.getByLabelText('Unsubscribe old/#'));
    await waitFor(() => expect(hoisted.unsubscribe).toHaveBeenCalledWith(id, 'old/#'));
  });

  it('passes v5 subscription options and identifier', async () => {
    const id = seed({ status: 'connected', protocolVersion: 5 });
    render(<MqttClient />);
    openTab(/Subscribe/);
    change(await screen.findByPlaceholderText(/sensors/), 'v5/t');
    fireEvent.click(screen.getByLabelText('No local'));
    change(screen.getByLabelText('Subscription ID'), '12');
    fireEvent.click(screen.getByRole('button', { name: 'Subscribe' }));
    await waitFor(() => expect(hoisted.subscribe).toHaveBeenCalledOnce());
    expect(hoisted.subscribe).toHaveBeenCalledWith({
      connectionId: id,
      topicFilter: 'v5/t',
      qos: 0,
      options: { noLocal: true },
      subscriptionIdentifier: 12,
    });
  });

  it('subscribes on v5 with no options set', async () => {
    seed({ status: 'connected', protocolVersion: 5 });
    render(<MqttClient />);
    openTab(/Subscribe/);
    change(await screen.findByPlaceholderText(/sensors/), 'plain');
    fireEvent.click(screen.getByRole('button', { name: 'Subscribe' }));
    await waitFor(() => expect(hoisted.subscribe).toHaveBeenCalledOnce());
    expect(hoisted.subscribe).toHaveBeenCalledWith(
      expect.not.objectContaining({ options: expect.anything() })
    );
  });
});

describe('MqttClient connection settings', () => {
  it('picks TLS files, ignoring a cancelled dialog', async () => {
    const id = seed({ brokerUrl: 'wss://h/mqtt' });
    render(<MqttClient />);
    openOptions();
    const browse = await screen.findAllByRole('button', { name: 'Choose file' });
    hoisted.openFile.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    fireEvent.click(browse[0] as HTMLElement);
    await waitFor(() => expect(hoisted.openFile).toHaveBeenCalledTimes(1));
    expect(useMqttStore.getState().connections[id]?.tls?.caPath).toBeUndefined();

    hoisted.openFile.mockResolvedValueOnce({ canceled: false, filePaths: ['/c.pem'] });
    fireEvent.click(browse[1] as HTMLElement);
    await waitFor(() =>
      expect(useMqttStore.getState().connections[id]?.tls?.certPath).toBe('/c.pem')
    );
    hoisted.openFile.mockResolvedValueOnce({ canceled: false, filePaths: [] });
    fireEvent.click(browse[2] as HTMLElement);
    await waitFor(() => expect(hoisted.openFile).toHaveBeenCalledTimes(3));
    expect(useMqttStore.getState().connections[id]?.tls?.keyPath).toBeUndefined();
  });

  it('stores and clears enhanced-auth data, reporting failures', async () => {
    const id = seed({ protocolVersion: 5, connectProperties: { authenticationMethod: 'SCRAM' } });
    render(<MqttClient />);
    openOptions();
    const input = screen.getByLabelText('Auth data') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'tok' } });
    fireEvent.blur(input);
    await waitFor(() =>
      expect(useMqttStore.getState().connections[id]?.connectProperties?.authenticationData).toBe(
        MQTT_SECRET_SENTINEL
      )
    );
    expect(useMqttStore.getState().connections[id]?.connectProperties?.authenticationMethod).toBe(
      'SCRAM'
    );

    fireEvent.click(await screen.findByText('Clear stored auth data'));
    await waitFor(() => expect(hoisted.removeBrokerSecret).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(
        useMqttStore.getState().connections[id]?.connectProperties?.authenticationData
      ).toBeUndefined()
    );

    hoisted.putBrokerSecret.mockRejectedValueOnce(new Error('denied'));
    const again = screen.getByLabelText('Auth data') as HTMLInputElement;
    fireEvent.change(again, { target: { value: 'tok2' } });
    fireEvent.blur(again);
    await waitFor(() =>
      expect(useMqttStore.getState().connections[id]?.messages.at(-1)?.error).toContain('denied')
    );
    hoisted.putBrokerSecret.mockRejectedValueOnce('nope');
    fireEvent.change(again, { target: { value: 'tok3' } });
    fireEvent.blur(again);
    await waitFor(() =>
      expect(useMqttStore.getState().connections[id]?.messages.at(-1)?.error).toContain('nope')
    );
  });

  it('edits the last will through the store', async () => {
    const id = seed({});
    render(<MqttClient />);
    openOptions();
    fireEvent.click(screen.getByRole('switch', { name: 'Last will' }));
    expect(useMqttStore.getState().connections[id]?.lwt).toBeDefined();
    fireEvent.change(screen.getByLabelText('Will topic'), { target: { value: 'w/t' } });
    expect(useMqttStore.getState().connections[id]?.lwt?.topic).toBe('w/t');
  });
});
