import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { MqttConnection } from '@/features/mqtt/store/useMqttStore';
import { MQTT_SECRET_SENTINEL } from '@/features/mqtt/store/useMqttStore';
import { MqttConnectionForm } from '../MqttConnectionForm';
import { formatUserProperties, parseUserProperties } from '../MqttUserPropertiesField';

vi.mock('@/components/ui/select', async () => {
  const mod = await import('./selectMock');
  return mod.nativeSelectModule;
});

function makeConnection(over: Partial<MqttConnection> = {}): MqttConnection {
  return {
    id: 'c1',
    name: 'Broker',
    brokerUrl: 'mqtt://localhost:1883',
    protocolVersion: 4,
    clientId: 'cid',
    keepalive: 60,
    cleanStart: true,
    connectTimeout: 30000,
    autoReconnect: false,
    status: 'disconnected',
    subscriptions: [],
    messages: [],
    templates: [],
    createdAt: 0,
    ...over,
  };
}

function setup(over: Partial<MqttConnection> = {}, extra: { noAuth?: boolean } = {}) {
  const handlers = {
    onPasswordDraftChange: vi.fn(),
    onPassphraseDraftChange: vi.fn(),
    onPickTlsFile: vi.fn(),
    onUpdateConnection: vi.fn(),
    onUpdateLwt: vi.fn(),
    onUpdateTls: vi.fn(),
    onAuthDataCommit: vi.fn(),
  };
  const { onAuthDataCommit, ...rest } = handlers;
  const view = render(
    <MqttConnectionForm
      connection={makeConnection(over)}
      passwordDraft=""
      passphraseDraft=""
      {...rest}
      {...(extra.noAuth ? {} : { onAuthDataCommit })}
    />
  );
  return { handlers, ...view };
}

it('locks every option while connected, but not the help beside it', () => {
  const connection = makeConnection({
    brokerUrl: 'mqtts://localhost:8883',
    protocolVersion: 5,
    lwt: { topic: 't', payload: '', qos: 0, retain: false },
  });
  const form = (live: boolean) => (
    <MqttConnectionForm
      connection={connection}
      live={live}
      passwordDraft=""
      passphraseDraft=""
      onPasswordDraftChange={vi.fn()}
      onPassphraseDraftChange={vi.fn()}
      onPickTlsFile={vi.fn()}
      onUpdateConnection={vi.fn()}
      onUpdateLwt={vi.fn()}
      onUpdateTls={vi.fn()}
    />
  );
  const { container, rerender } = render(form(true));
  const isTip = (el: Element) => el.getAttribute('aria-label')?.startsWith('About ');
  const controls = () => [...container.querySelectorAll('input, select, textarea, button')];
  expect(screen.getByText('Disconnect to change these options.')).toBeInTheDocument();
  expect(controls().filter(isTip)).toHaveLength(3);
  for (const el of controls()) {
    if (isTip(el)) expect(el).toBeEnabled();
    else expect(el).toBeDisabled();
  }
  rerender(form(false));
  for (const el of controls()) expect(el).toBeEnabled();
});

it('waits for a connect timeout that is more than 0', () => {
  const { handlers } = setup();
  const field = screen.getByLabelText('Connect timeout (ms)');
  fireEvent.change(field, { target: { value: '0' } });
  expect(handlers.onUpdateConnection).not.toHaveBeenCalled();
  fireEvent.change(field, { target: { value: '5000' } });
  expect(handlers.onUpdateConnection).toHaveBeenLastCalledWith({ connectTimeout: 5000 });
});

it('shows each connection its own user properties, and keeps half-typed lines', () => {
  const form = (id: string, userProperties: Record<string, string>) => (
    <MqttConnectionForm
      connection={makeConnection({
        id,
        protocolVersion: 5,
        connectProperties: { userProperties },
        lwt: { topic: 't', payload: '', qos: 0, retain: false, properties: { userProperties } },
      })}
      passwordDraft=""
      passphraseDraft=""
      onPasswordDraftChange={vi.fn()}
      onPassphraseDraftChange={vi.fn()}
      onPickTlsFile={vi.fn()}
      onUpdateConnection={vi.fn()}
      onUpdateLwt={vi.fn()}
      onUpdateTls={vi.fn()}
    />
  );
  const { rerender } = render(form('a', { tab: 'one' }));
  const fields = () => screen.getAllByLabelText('User properties (key=value per line)');
  expect(fields().map((el) => (el as HTMLTextAreaElement).value)).toEqual(['tab=one', 'tab=one']);
  rerender(form('b', { tab: 'two' }));
  expect(fields().map((el) => (el as HTMLTextAreaElement).value)).toEqual(['tab=two', 'tab=two']);

  change(fields()[0]!, 'tab=two\nhalf');
  expect(fields()[0]).toHaveValue('tab=two\nhalf');
});

const change = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

describe('user property helpers', () => {
  it('parses key=value lines and ignores malformed ones', () => {
    expect(parseUserProperties('a=1\n=bad\nnoeq\n b = c=d ')).toEqual({ a: '1', b: 'c=d' });
    expect(parseUserProperties('')).toBeUndefined();
    expect(formatUserProperties({ a: '1', b: '2' })).toBe('a=1\nb=2');
    expect(formatUserProperties(undefined)).toBe('');
  });
});

describe('MqttConnectionForm (3.1.1)', () => {
  it('edits basic fields and hides v5 / TLS / will sections', () => {
    const { handlers } = setup();
    expect(screen.queryByLabelText('Receive maximum')).toBeNull();
    expect(screen.queryByText('TLS')).toBeNull();
    expect(screen.queryByLabelText('Will topic')).toBeNull();
    expect(screen.getByText('Clean session')).toBeTruthy();
    expect(screen.queryByLabelText('Session expiry (seconds)')).toBeNull();

    change(screen.getByDisplayValue('Broker'), 'New');
    expect(handlers.onUpdateConnection).toHaveBeenLastCalledWith({ name: 'New' });
    change(screen.getByDisplayValue('cid'), 'zzz');
    expect(handlers.onUpdateConnection).toHaveBeenLastCalledWith({ clientId: 'zzz' });
    change(screen.getByDisplayValue('60'), '30');
    expect(handlers.onUpdateConnection).toHaveBeenLastCalledWith({ keepalive: 30 });
    const timeout = screen.getByLabelText('Connect timeout (ms)');
    // Emptying the field to type another number keeps it empty and saves nothing.
    handlers.onUpdateConnection.mockClear();
    change(timeout, '');
    expect(timeout).toHaveValue(null);
    expect(handlers.onUpdateConnection).not.toHaveBeenCalled();
    change(timeout, '500');
    expect(handlers.onUpdateConnection).toHaveBeenLastCalledWith({ connectTimeout: 500 });
    change(screen.getByLabelText('Username'), 'bob');
    expect(handlers.onUpdateConnection).toHaveBeenLastCalledWith({ username: 'bob' });
    change(screen.getByLabelText('Username'), '');
    // empty username on an already-empty input is not a change event; use a prefilled one below
    change(screen.getByLabelText('Password'), 'pw');
    expect(handlers.onPasswordDraftChange).toHaveBeenCalledWith('pw');

    fireEvent.click(screen.getByRole('switch', { name: 'Clean session' }));
    expect(handlers.onUpdateConnection).toHaveBeenLastCalledWith({ cleanStart: false });
    fireEvent.click(screen.getByRole('switch', { name: 'Auto-reconnect' }));
    expect(handlers.onUpdateConnection).toHaveBeenLastCalledWith({ autoReconnect: true });

    const selects = screen.getAllByRole('combobox');
    change(selects[0] as HTMLElement, '5');
    expect(handlers.onUpdateConnection).toHaveBeenLastCalledWith({ protocolVersion: 5 });
  });

  it('shows the stored-password placeholder and clears an existing username', () => {
    const { handlers } = setup({ username: 'u', password: MQTT_SECRET_SENTINEL });
    expect(screen.getByLabelText('Password')).toHaveAttribute(
      'placeholder',
      'Stored. Leave blank to keep it.'
    );
    change(screen.getByDisplayValue('u'), '');
    expect(handlers.onUpdateConnection).toHaveBeenLastCalledWith({ username: undefined });
  });

  it('toggles the last will on and off and edits its fields', () => {
    const first = setup();
    fireEvent.click(screen.getByRole('switch', { name: 'Last will' }));
    expect(first.handlers.onUpdateLwt).toHaveBeenLastCalledWith({
      topic: '',
      payload: '',
      qos: 0,
      retain: false,
    });
    first.unmount();

    const { handlers } = setup({ lwt: { topic: 't', payload: 'p', qos: 1, retain: true } });
    expect(screen.queryByText('MQTT 5 will properties')).toBeNull();
    change(screen.getByDisplayValue('t'), 't2');
    expect(handlers.onUpdateLwt).toHaveBeenLastCalledWith(expect.objectContaining({ topic: 't2' }));
    change(screen.getByDisplayValue('p'), 'p2');
    expect(handlers.onUpdateLwt).toHaveBeenLastCalledWith(
      expect.objectContaining({ payload: 'p2' })
    );
    const selects = screen.getAllByRole('combobox');
    change(selects[selects.length - 1] as HTMLElement, '2');
    expect(handlers.onUpdateLwt).toHaveBeenLastCalledWith(expect.objectContaining({ qos: 2 }));
    fireEvent.click(screen.getByRole('switch', { name: 'Retain' }));
    expect(handlers.onUpdateLwt).toHaveBeenLastCalledWith(
      expect.objectContaining({ retain: false })
    );
    fireEvent.click(screen.getByRole('switch', { name: 'Last will' }));
    expect(handlers.onUpdateLwt).toHaveBeenLastCalledWith(undefined);
  });
});

describe('MqttConnectionForm (TLS)', () => {
  it('shows TLS controls for mqtts and wss, and routes file/pass/verify actions', () => {
    const { handlers } = setup({
      brokerUrl: 'MQTTS://broker',
      tls: { caPath: '/ca.pem', passphrase: MQTT_SECRET_SENTINEL, rejectUnauthorized: false },
    });
    expect(screen.getByText('TLS')).toBeTruthy();
    expect(screen.getByDisplayValue('/ca.pem')).toBeTruthy();
    expect(screen.getByLabelText('Key passphrase')).toHaveAttribute(
      'placeholder',
      'Stored. Leave blank to keep it.'
    );
    const browse = screen.getAllByRole('button', { name: 'Choose file' });
    fireEvent.click(browse[0] as HTMLElement);
    fireEvent.click(browse[1] as HTMLElement);
    fireEvent.click(browse[2] as HTMLElement);
    expect(handlers.onPickTlsFile.mock.calls.map((c) => c[0])).toEqual([
      'caPath',
      'certPath',
      'keyPath',
    ]);
    fireEvent.click(screen.getByRole('switch', { name: 'Verify server certificate' }));
    expect(handlers.onUpdateTls).toHaveBeenCalledWith(
      expect.objectContaining({ rejectUnauthorized: true })
    );
  });

  it('uses defaults when no tls object exists', () => {
    const { handlers } = setup({ brokerUrl: 'wss://host/mqtt' });
    change(screen.getByLabelText('Key passphrase'), 'pp');
    expect(handlers.onPassphraseDraftChange).toHaveBeenCalledWith('pp');
    fireEvent.click(screen.getByRole('switch', { name: 'Verify server certificate' }));
    expect(handlers.onUpdateTls).toHaveBeenCalledWith({ rejectUnauthorized: false });
  });
});

describe('MqttConnectionForm (MQTT 5)', () => {
  it('edits session expiry, clean start label and client id placeholder', () => {
    const { handlers } = setup({ protocolVersion: 5, sessionExpiryInterval: 10 });
    expect(screen.getByText('Clean start')).toBeTruthy();
    expect(screen.getByPlaceholderText('Assigned by the broker')).toBeTruthy();
    change(screen.getByDisplayValue('10'), '20');
    expect(handlers.onUpdateConnection).toHaveBeenLastCalledWith({ sessionExpiryInterval: 20 });
    change(screen.getByDisplayValue('10'), '');
    expect(handlers.onUpdateConnection).toHaveBeenLastCalledWith({
      sessionExpiryInterval: undefined,
    });
  });

  it('shows the assigned client id', () => {
    setup({ protocolVersion: 5, clientId: '', assignedClientId: 'auto-1' });
    expect(screen.getByLabelText('Client ID')).toHaveAttribute('placeholder', 'auto-1');
  });

  it('patches CONNECT properties', () => {
    const { handlers } = setup({
      protocolVersion: 5,
      connectProperties: { receiveMaximum: 5, authenticationMethod: 'SCRAM' },
    });
    change(screen.getByDisplayValue('5'), '9');
    expect(handlers.onUpdateConnection).toHaveBeenLastCalledWith({
      connectProperties: { receiveMaximum: 9, authenticationMethod: 'SCRAM' },
    });
    change(screen.getByDisplayValue('5'), 'abc');
    expect(handlers.onUpdateConnection).toHaveBeenLastCalledWith({
      connectProperties: { receiveMaximum: undefined, authenticationMethod: 'SCRAM' },
    });
    change(screen.getByDisplayValue('SCRAM'), 'PLAIN');
    expect(handlers.onUpdateConnection).toHaveBeenLastCalledWith({
      connectProperties: { receiveMaximum: 5, authenticationMethod: 'PLAIN' },
    });
    fireEvent.click(screen.getByLabelText('Request response information'));
    expect(handlers.onUpdateConnection).toHaveBeenLastCalledWith({
      connectProperties: expect.objectContaining({ requestResponseInformation: true }),
    });
    fireEvent.click(screen.getByLabelText('Request problem information'));
    expect(handlers.onUpdateConnection).toHaveBeenLastCalledWith({
      connectProperties: expect.objectContaining({ requestProblemInformation: false }),
    });
  });

  it('re-enables problem information and turns response information back off', () => {
    const { handlers } = setup({
      protocolVersion: 5,
      connectProperties: { requestResponseInformation: true, requestProblemInformation: false },
    });
    fireEvent.click(screen.getByLabelText('Request response information'));
    expect(handlers.onUpdateConnection).toHaveBeenLastCalledWith({
      connectProperties: expect.objectContaining({ requestResponseInformation: undefined }),
    });
    fireEvent.click(screen.getByLabelText('Request problem information'));
    expect(handlers.onUpdateConnection).toHaveBeenLastCalledWith({
      connectProperties: expect.objectContaining({ requestProblemInformation: undefined }),
    });
  });

  it('commits auth data on blur, ignores empty blur and clears stored data', () => {
    const { handlers } = setup({ protocolVersion: 5 });
    const input = screen.getByLabelText('Auth data') as HTMLInputElement;
    fireEvent.blur(input);
    expect(handlers.onAuthDataCommit).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'secret' } });
    fireEvent.blur(input);
    expect(handlers.onAuthDataCommit).toHaveBeenCalledWith('secret');
    expect(input.value).toBe('');
    expect(screen.queryByText('Clear stored auth data')).toBeNull();
  });

  it('offers to clear stored auth data', () => {
    const { handlers } = setup({
      protocolVersion: 5,
      connectProperties: { authenticationData: MQTT_SECRET_SENTINEL },
    });
    const input = screen.getByLabelText('Auth data') as HTMLInputElement;
    fireEvent.click(screen.getByText('Clear stored auth data'));
    expect(handlers.onAuthDataCommit).toHaveBeenCalledWith('');
    fireEvent.change(input, { target: { value: 'x' } });
    fireEvent.blur(input);
    expect(handlers.onAuthDataCommit).toHaveBeenCalledWith('x');
  });

  it('tolerates a missing onAuthDataCommit callback', () => {
    setup(
      { protocolVersion: 5, connectProperties: { authenticationData: MQTT_SECRET_SENTINEL } },
      { noAuth: true }
    );
    const input = screen.getByLabelText('Auth data') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'x' } });
    fireEvent.blur(input);
    fireEvent.click(screen.getByText('Clear stored auth data'));
    expect(input.value).toBe('');
  });

  it('parses connect user properties on blur', () => {
    const { handlers } = setup({
      protocolVersion: 5,
      connectProperties: { userProperties: { a: '1' } },
    });
    const area = screen.getByDisplayValue('a=1');
    fireEvent.change(area, { target: { value: 'k=v' } });
    fireEvent.blur(area);
    expect(handlers.onUpdateConnection).toHaveBeenLastCalledWith({
      connectProperties: { userProperties: { k: 'v' } },
    });
  });

  it('edits will properties on a v5 last will', () => {
    const { handlers } = setup({
      protocolVersion: 5,
      lwt: {
        topic: 't',
        payload: 'p',
        qos: 0,
        retain: false,
        properties: {
          willDelayInterval: 3,
          messageExpiryInterval: 4,
          contentType: 'text/x',
          userProperties: { u: 'v' },
          payloadFormatIndicator: true,
        },
      },
    });
    expect(screen.getByText('MQTT 5 will properties')).toBeTruthy();
    const last = () => handlers.onUpdateLwt.mock.calls.at(-1)?.[0];
    change(screen.getByDisplayValue('3'), '8');
    expect(last().properties.willDelayInterval).toBe(8);
    change(screen.getByDisplayValue('4'), '9');
    expect(last().properties.messageExpiryInterval).toBe(9);
    change(screen.getByDisplayValue('text/x'), 'text/y');
    expect(last().properties.contentType).toBe('text/y');
    change(screen.getByLabelText('Response topic'), 'resp');
    expect(last().properties.responseTopic).toBe('resp');
    change(screen.getByLabelText('Correlation data'), 'corr');
    expect(last().properties.correlationData).toBe('corr');
    fireEvent.click(screen.getByLabelText('Mark the payload as UTF-8 text'));
    // payloadFormatIndicator was true -> toggling off clears it
    expect(last().properties.payloadFormatIndicator).toBeUndefined();
    const area = screen.getByDisplayValue('u=v');
    fireEvent.change(area, { target: { value: 'x=y' } });
    fireEvent.blur(area);
    expect(last().properties.userProperties).toEqual({ x: 'y' });
  });

  it('will property patches are no-ops-safe without properties object', () => {
    const { handlers } = setup({
      protocolVersion: 5,
      lwt: { topic: 't', payload: 'p', qos: 0, retain: false },
    });
    fireEvent.click(screen.getByLabelText('Mark the payload as UTF-8 text'));
    expect(handlers.onUpdateLwt).toHaveBeenLastCalledWith(
      expect.objectContaining({ properties: { payloadFormatIndicator: true } })
    );
  });
});

describe('MqttConnectionForm label associations', () => {
  it('names the key fields by their visible labels', () => {
    setup({
      brokerUrl: 'mqtts://{{host}}:8883',
      protocolVersion: 5,
      lwt: { topic: 'w', payload: '', qos: 0, retain: false },
    });
    for (const name of [
      'Connection name',
      'Client ID',
      'Keepalive (seconds)',
      'Connect timeout (ms)',
      'Session expiry (seconds)',
      'Username',
      'Password',
      'Auth data',
      'Key passphrase',
      'Will topic',
      'Receive maximum',
      'Content type',
    ]) {
      expect(screen.getByLabelText(name)).toBeTruthy();
    }
    expect(screen.getByRole('switch', { name: 'Clean start' })).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Auto-reconnect' })).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Verify server certificate' })).toBeTruthy();
  });
});
