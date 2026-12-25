import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type ArazzoStoredDocument, useArazzoWorkflowStore } from '@/store/useArazzoWorkflowStore';
import { parseArazzoImport } from '../../lib/arazzoIO';
import { ArazzoBrokerLoginsDialog } from '../ArazzoBrokerLoginsDialog';

const { put, removeSecret, toast, openFile, electron } = vi.hoisted(() => {
  const openFile = vi.fn(
    async (_options: unknown): Promise<{ canceled: boolean; filePaths: string[] }> => ({
      canceled: true,
      filePaths: [],
    })
  );
  return {
    put: vi.fn(async (_key: string, _value: string, _label?: string): Promise<void> => undefined),
    removeSecret: vi.fn(async (_key: string) => undefined),
    toast: { success: vi.fn(), error: vi.fn() },
    openFile,
    electron: { api: { dialog: { openFile } } as { dialog: { openFile: typeof openFile } } | null },
  };
});
vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/platform')>()),
  getElectronAPI: () => electron.api,
}));
vi.mock('@/lib/shared/broker-secrets', () => ({
  putBrokerSecret: (key: string, value: string, label?: string) => put(key, value, label),
  removeBrokerSecret: (key: string) => removeSecret(key),
  copyBrokerSecret: vi.fn(async () => true),
}));
vi.mock('sonner', () => ({ toast }));

const FIXTURES = join(__dirname, '../../../../../shared/arazzo/__tests__/fixtures');
const file = (name: string) => ({ name, text: readFileSync(join(FIXTURES, name), 'utf8') });

describe('ArazzoBrokerLoginsDialog', () => {
  it('lists each broker server and saves a login without keeping the password in the store', async () => {
    const imported = parseArazzoImport(
      [
        file('cross-protocol.arazzo.yaml'),
        file('shop.openapi.yaml'),
        file('shop-events.asyncapi.yaml'),
      ],
      'c'
    );
    if (!imported.ok) throw new Error(imported.error);
    useArazzoWorkflowStore.setState({ documents: [imported.stored] });
    const user = userEvent.setup();
    render(<ArazzoBrokerLoginsDialog stored={imported.stored} onClose={vi.fn()} />);

    expect(screen.getByText('shopEvents.kafka')).toBeInTheDocument();
    expect(screen.getByText('shopEvents.mqtt')).toBeInTheDocument();
    // Only the Kafka server offers a SASL mechanism.
    expect(screen.getAllByLabelText('SASL mechanism')).toHaveLength(1);

    const users = screen.getAllByLabelText('User name');
    const passwords = screen.getAllByLabelText('Password');
    await user.type(users[0] as HTMLElement, 'svc');
    await user.type(passwords[0] as HTMLElement, 's3cret');
    await user.click(screen.getAllByRole('button', { name: 'Save login' })[0] as HTMLElement);

    await waitFor(() =>
      expect(useArazzoWorkflowStore.getState().documents[0]?.brokerLogins).toEqual({
        'shopEvents.kafka': { username: 'svc', mechanism: 'PLAIN', hasPassword: true },
      })
    );
    expect(put).toHaveBeenCalledWith(
      `arazzo:${imported.stored.id}:shopEvents.kafka:password`,
      's3cret',
      'Arazzo broker login shopEvents.kafka'
    );
    expect(JSON.stringify(useArazzoWorkflowStore.getState())).not.toContain('s3cret');
    expect(passwords[0]).toHaveValue('');
  });
});

function shop(): ArazzoStoredDocument {
  const imported = parseArazzoImport(
    [
      file('cross-protocol.arazzo.yaml'),
      file('shop.openapi.yaml'),
      file('shop-events.asyncapi.yaml'),
    ],
    'c'
  );
  if (!imported.ok) throw new Error(imported.error);
  return imported.stored;
}

describe('ArazzoBrokerLoginsDialog saved logins and failures', () => {
  beforeEach(() => {
    put.mockClear();
    removeSecret.mockClear();
    toast.success.mockClear();
    toast.error.mockClear();
  });

  it('says so when the sources declare no broker servers, and closes on Done or Escape', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<ArazzoBrokerLoginsDialog stored={{ ...shop(), sources: {} }} onClose={onClose} />);
    expect(
      screen.getByText("This file's AsyncAPI sources have no Kafka or MQTT servers.")
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('shows saved logins and removes one, deleting its stored password', async () => {
    const stored = shop();
    const events = stored.sources.shopEvents?.document as {
      servers: Record<string, Record<string, unknown>>;
    };
    events.servers.kafka = { ...events.servers.kafka, security: [{ type: 'plain' }] };
    stored.brokerLogins = {
      'shopEvents.kafka': { username: 'svc', mechanism: 'SCRAM-SHA-256', hasPassword: true },
      'shopEvents.mqtt': { username: 'device', hasPassword: false },
    };
    useArazzoWorkflowStore.setState({ documents: [stored] });
    const user = userEvent.setup();
    render(<ArazzoBrokerLoginsDialog stored={stored} onClose={vi.fn()} />);

    expect(screen.getByText('localhost:9092')).toBeInTheDocument();
    expect(screen.getByText('localhost:1883')).toBeInTheDocument();
    // Both are saved, so neither still asks for a login.
    expect(screen.queryByText('Login required')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Remove login' })).toHaveLength(2);
    const [kafkaPassword, mqttPassword] = screen.getAllByLabelText('Password');
    expect(kafkaPassword).toHaveAttribute('placeholder', 'Saved');
    expect(mqttPassword).toHaveAttribute('placeholder', '');
    expect(screen.getByLabelText('SASL mechanism')).toHaveValue('SCRAM-SHA-256');
    // The saved password is not offered as a saved OAuth token.
    await user.selectOptions(screen.getByLabelText('SASL mechanism'), 'OAUTHBEARER');
    expect(screen.getByLabelText('OAuth token')).toHaveAttribute('placeholder', '');
    await user.selectOptions(screen.getByLabelText('SASL mechanism'), 'SCRAM-SHA-256');
    expect(
      screen.getAllByLabelText('User name').map((input) => (input as HTMLInputElement).value)
    ).toEqual(['svc', 'device']);

    await user.click(screen.getAllByRole('button', { name: 'Remove login' })[0] as HTMLElement);
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Removed the login for shopEvents.kafka')
    );
    expect(removeSecret).toHaveBeenCalledWith(`arazzo:${stored.id}:shopEvents.kafka:password`);
    expect(useArazzoWorkflowStore.getState().documents[0]?.brokerLogins).toEqual({
      'shopEvents.mqtt': { username: 'device', hasPassword: false },
    });
    expect(screen.getAllByLabelText('User name')[0]).toHaveValue('');
  });

  it('saves an MQTT login without a SASL mechanism', async () => {
    const stored = shop();
    useArazzoWorkflowStore.setState({ documents: [stored] });
    const user = userEvent.setup();
    render(<ArazzoBrokerLoginsDialog stored={stored} onClose={vi.fn()} />);
    await user.type(screen.getAllByLabelText('User name')[1] as HTMLElement, 'device');
    await user.click(screen.getAllByRole('button', { name: 'Save login' })[1] as HTMLElement);
    await waitFor(() =>
      expect(useArazzoWorkflowStore.getState().documents[0]?.brokerLogins).toEqual({
        'shopEvents.mqtt': { username: 'device', hasPassword: false },
      })
    );
    expect(toast.success).toHaveBeenCalledWith('Saved the login for shopEvents.mqtt');
    expect(put).not.toHaveBeenCalled();
  });

  it('reports a failed save and keeps the typed password', async () => {
    put.mockRejectedValueOnce(new Error('secret store locked')).mockRejectedValueOnce('denied');
    const stored = shop();
    useArazzoWorkflowStore.setState({ documents: [stored] });
    const user = userEvent.setup();
    render(<ArazzoBrokerLoginsDialog stored={stored} onClose={vi.fn()} />);
    await user.type(screen.getAllByLabelText('User name')[0] as HTMLElement, 'svc');
    await user.type(screen.getAllByLabelText('Password')[0] as HTMLElement, 'pw');
    const save = screen.getAllByRole('button', { name: 'Save login' })[0] as HTMLElement;
    await user.click(save);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('secret store locked'));
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('denied'));
    expect(screen.getAllByLabelText('Password')[0]).toHaveValue('pw');
    expect(useArazzoWorkflowStore.getState().documents[0]?.brokerLogins).toBeUndefined();
  });
});

function secureShop(): ArazzoStoredDocument {
  const stored = shop();
  const events = stored.sources.shopEvents?.document as {
    servers: Record<string, Record<string, unknown>>;
  };
  events.servers.kafka = { ...events.servers.kafka, protocol: 'kafka-secure' };
  events.servers.mqtt = { ...events.servers.mqtt, protocol: 'mqtts' };
  return stored;
}

describe('ArazzoBrokerLoginsDialog mechanisms and TLS', () => {
  beforeEach(() => {
    put.mockClear();
    toast.success.mockClear();
    toast.error.mockClear();
    openFile.mockClear();
    electron.api = { dialog: { openFile } };
  });

  it('saves an OAuth token in place of a password, with no user name', async () => {
    const stored = shop();
    useArazzoWorkflowStore.setState({ documents: [stored] });
    const user = userEvent.setup();
    render(<ArazzoBrokerLoginsDialog stored={stored} onClose={vi.fn()} />);
    await user.selectOptions(screen.getByLabelText('SASL mechanism'), 'OAUTHBEARER');
    // Only the MQTT server still asks for a user name.
    expect(screen.getAllByLabelText('User name')).toHaveLength(1);
    await user.type(screen.getByLabelText('OAuth token'), 'tok');
    await user.click(screen.getAllByRole('button', { name: 'Save login' })[0] as HTMLElement);
    await waitFor(() =>
      expect(useArazzoWorkflowStore.getState().documents[0]?.brokerLogins).toEqual({
        'shopEvents.kafka': { mechanism: 'OAUTHBEARER', hasPassword: true },
      })
    );
    expect(put).toHaveBeenCalledWith(
      `arazzo:${stored.id}:shopEvents.kafka:password`,
      'tok',
      'Arazzo broker login shopEvents.kafka'
    );
    expect(screen.getByLabelText('OAuth token')).toHaveValue('');
  });

  it('asks for an AWS region and profile and warns when the server is no MSK endpoint', async () => {
    const stored = shop();
    useArazzoWorkflowStore.setState({ documents: [stored] });
    const user = userEvent.setup();
    render(<ArazzoBrokerLoginsDialog stored={stored} onClose={vi.fn()} />);
    await user.selectOptions(screen.getByLabelText('SASL mechanism'), 'AWS_MSK_IAM');
    expect(screen.queryByLabelText('OAuth token')).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('AWS region'), 'eu-west-1');
    await user.type(screen.getByLabelText('AWS profile'), 'dev');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'AWS MSK IAM needs a kafkas: (TLS) server URL; localhost:9092 does not use TLS.'
    );
    // The URL can be overridden for a run, so the warning does not block saving.
    await user.click(screen.getAllByRole('button', { name: 'Save login' })[0] as HTMLElement);
    await waitFor(() =>
      expect(useArazzoWorkflowStore.getState().documents[0]?.brokerLogins).toEqual({
        'shopEvents.kafka': {
          mechanism: 'AWS_MSK_IAM',
          region: 'eu-west-1',
          profile: 'dev',
          hasPassword: false,
        },
      })
    );
    expect(put).not.toHaveBeenCalled();
  });

  it('offers client certificates on TLS servers only and explains why', async () => {
    const stored = shop();
    useArazzoWorkflowStore.setState({ documents: [stored] });
    const user = userEvent.setup();
    render(<ArazzoBrokerLoginsDialog stored={stored} onClose={vi.fn()} />);
    expect(screen.queryByLabelText('CA certificate')).not.toBeInTheDocument();
    for (const [server, protocol] of [
      ['shopEvents.kafka', 'kafka-secure'],
      ['shopEvents.mqtt', 'mqtts or secure-mqtt'],
    ]) {
      await user.click(
        screen.getByRole('button', { name: `About client certificates for ${server}` })
      );
      expect(await screen.findByRole('tooltip')).toHaveTextContent(
        `AsyncAPI protocol ${protocol}.`
      );
    }
    await user.selectOptions(screen.getByLabelText('SASL mechanism'), '');
    await user.click(screen.getAllByRole('button', { name: 'Save login' })[0] as HTMLElement);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Choose a mechanism or add a client certificate.')
    );
  });

  it('saves a certificate-only Kafka login with files picked by Browse and a key passphrase', async () => {
    const stored = secureShop();
    useArazzoWorkflowStore.setState({ documents: [stored] });
    openFile
      .mockResolvedValueOnce({ canceled: false, filePaths: ['/certs/client.pem'] })
      .mockResolvedValueOnce({ canceled: false, filePaths: [] });
    const user = userEvent.setup();
    render(<ArazzoBrokerLoginsDialog stored={stored} onClose={vi.fn()} />);
    expect(screen.getAllByLabelText('CA certificate')).toHaveLength(2);
    await user.selectOptions(screen.getByLabelText('SASL mechanism'), '');
    expect(screen.queryAllByLabelText('Password')).toHaveLength(1);
    await user.click(
      screen.getAllByRole('button', { name: 'Browse for the client certificate' })[0] as HTMLElement
    );
    await waitFor(() =>
      expect(screen.getAllByLabelText('Client certificate')[0]).toHaveValue('/certs/client.pem')
    );
    // A pick that returns no file leaves the field as it is.
    await user.click(
      screen.getAllByRole('button', { name: 'Browse for the client key' })[0] as HTMLElement
    );
    await waitFor(() => expect(openFile).toHaveBeenCalledTimes(2));
    expect(screen.getAllByLabelText('Client key')[0]).toHaveValue('');
    await user.type(screen.getAllByLabelText('Client key')[0] as HTMLElement, '/certs/client.key');
    await user.type(screen.getAllByLabelText('CA certificate')[0] as HTMLElement, '/certs/ca.pem');
    await user.type(screen.getAllByLabelText('Key passphrase')[0] as HTMLElement, 'pp');
    await user.click(screen.getAllByRole('button', { name: 'Save login' })[0] as HTMLElement);
    await waitFor(() =>
      expect(useArazzoWorkflowStore.getState().documents[0]?.brokerLogins).toEqual({
        'shopEvents.kafka': {
          tls: {
            caPath: '/certs/ca.pem',
            certPath: '/certs/client.pem',
            keyPath: '/certs/client.key',
          },
          hasPassword: false,
          hasTlsPassphrase: true,
        },
      })
    );
    expect(put).toHaveBeenCalledWith(
      `arazzo:${stored.id}:shopEvents.kafka:tls-passphrase`,
      'pp',
      'Arazzo broker key passphrase shopEvents.kafka'
    );
    expect(screen.getAllByLabelText('Key passphrase')[0]).toHaveValue('');
  });

  it('does nothing on Browse when the pick is cancelled or the desktop bridge is absent', async () => {
    const stored = secureShop();
    useArazzoWorkflowStore.setState({ documents: [stored] });
    const user = userEvent.setup();
    render(<ArazzoBrokerLoginsDialog stored={stored} onClose={vi.fn()} />);
    const browseCa = screen.getAllByRole('button', { name: 'Browse for the ca certificate' });
    await user.click(browseCa[1] as HTMLElement);
    await waitFor(() => expect(openFile).toHaveBeenCalledTimes(1));
    electron.api = null;
    await user.click(browseCa[1] as HTMLElement);
    expect(openFile).toHaveBeenCalledTimes(1);
    expect(screen.getAllByLabelText('CA certificate')[1]).toHaveValue('');
  });

  it('shows what a saved login uses: certificate only, a saved passphrase, or a legacy PLAIN user', async () => {
    const stored = secureShop();
    stored.brokerLogins = {
      'shopEvents.kafka': {
        tls: { certPath: '/c.pem', keyPath: '/k.pem' },
        hasPassword: false,
        hasTlsPassphrase: true,
      },
    };
    const { unmount } = render(<ArazzoBrokerLoginsDialog stored={stored} onClose={vi.fn()} />);
    expect(screen.getByLabelText('SASL mechanism')).toHaveValue('');
    expect(screen.getAllByLabelText('Client key')[0]).toHaveValue('/k.pem');
    expect(screen.getAllByLabelText('Key passphrase')[0]).toHaveAttribute('placeholder', 'Saved');
    expect(screen.getAllByLabelText('Key passphrase')[1]).toHaveAttribute('placeholder', '');
    unmount();

    stored.brokerLogins = { 'shopEvents.kafka': { username: 'svc', hasPassword: true } };
    render(<ArazzoBrokerLoginsDialog stored={stored} onClose={vi.fn()} />);
    expect(screen.getByLabelText('SASL mechanism')).toHaveValue('PLAIN');
  });
});
