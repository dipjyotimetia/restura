import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type ArazzoStoredDocument, useArazzoWorkflowStore } from '@/store/useArazzoWorkflowStore';
import { parseArazzoImport } from '../../lib/arazzoIO';
import { ArazzoBrokerLoginsDialog } from '../ArazzoBrokerLoginsDialog';

const { put, removeSecret, toast } = vi.hoisted(() => ({
  put: vi.fn(async (_key: string, _value: string, _label?: string): Promise<void> => undefined),
  removeSecret: vi.fn(async (_key: string) => undefined),
  toast: { success: vi.fn(), error: vi.fn() },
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
      screen.getByText("This document's AsyncAPI sources declare no Kafka or MQTT servers.")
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

    expect(
      screen.getByText('KAFKA · localhost:9092 · requires a login · saved with password')
    ).toBeInTheDocument();
    expect(screen.getByText('MQTT · localhost:1883 · saved')).toBeInTheDocument();
    const [kafkaPassword, mqttPassword] = screen.getAllByLabelText('Password');
    expect(kafkaPassword).toHaveAttribute('placeholder', 'Saved');
    expect(mqttPassword).toHaveAttribute('placeholder', '');
    expect(screen.getByLabelText('SASL mechanism')).toHaveValue('SCRAM-SHA-256');
    expect(
      screen.getAllByLabelText('User name').map((input) => (input as HTMLInputElement).value)
    ).toEqual(['svc', 'device']);

    await user.click(screen.getAllByRole('button', { name: 'Remove' })[0] as HTMLElement);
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
