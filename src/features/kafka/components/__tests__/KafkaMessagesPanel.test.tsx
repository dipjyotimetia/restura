import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { formatClockTime } from '@/lib/shared/console-format';
import type { KafkaConnection, KafkaMessage } from '../../store/useKafkaStore';
import { useKafkaStore } from '../../store/useKafkaStore';
import { KafkaMessagesPanel } from '../KafkaMessagesPanel';

const messages = [
  {
    id: 'activity-1',
    direction: 'system',
    topic: '',
    value: 'Subscribed to orders',
    timestamp: 1,
  },
  {
    id: 'record-1',
    direction: 'received',
    topic: 'orders',
    partition: 0,
    offset: '42',
    value: '',
    tombstone: true,
    timestamp: 2,
  },
] satisfies KafkaMessage[];

const connection: KafkaConnection = {
  id: 'connection-1',
  name: 'Kafka connection',
  clientId: 'restura-test',
  bootstrapBrokers: ['localhost:9092'],
  auth: { securityProtocol: 'PLAINTEXT' },
  status: 'connected',
  defaultTopic: 'orders',
  defaultPartitionKey: '',
  acks: 1,
  compression: 'none',
  idempotent: false,
  consumer: {
    groupId: 'restura-test',
    topics: ['orders'],
    fromBeginning: false,
    mode: 'committed',
    fallbackMode: 'latest',
    commitPolicy: 'manual',
    isolation: 'read-committed',
    groupProtocol: 'classic',
    status: 'subscribed',
  },
  messages,
  createdAt: 0,
};

function MessagesPanel({ conn = connection }: { conn?: KafkaConnection }) {
  const [paused, setPaused] = useState(false);
  return (
    <KafkaMessagesPanel
      connection={conn}
      paused={paused}
      onPausedChange={setPaused}
      compose={null}
    />
  );
}

describe('KafkaMessagesPanel', () => {
  it('owns view freezing and distinguishes system rows from Kafka records', async () => {
    useKafkaStore.setState((state) => ({
      ...state,
      connections: { ...state.connections, [connection.id]: connection },
      messageFilter: 'all',
      searchQuery: '',
    }));
    const user = userEvent.setup();
    render(<MessagesPanel />);

    expect(screen.getByRole('button', { name: 'Pause updates' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'System: Subscribed to orders' })).toBeVisible();
    expect(screen.getByText('Subscribed to orders')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Pause updates' }));

    expect(screen.getByRole('button', { name: 'Resume updates' })).toBeVisible();
  });

  it('pretty-prints JSON values in the inspector without rounding large integers', async () => {
    const record = {
      id: 'record-big',
      direction: 'received',
      topic: 'orders',
      partition: 0,
      offset: '43',
      value: '{"id":9007199254740993,"name":"o"}',
      timestamp: 3,
    } satisfies KafkaMessage;
    const withRecord = { ...connection, messages: [...messages, record] };
    useKafkaStore.setState((state) => ({
      ...state,
      connections: { ...state.connections, [connection.id]: withRecord },
      messageFilter: 'all',
      searchQuery: '',
    }));
    const user = userEvent.setup();
    render(<MessagesPanel conn={withRecord} />);

    await user.click(screen.getByRole('button', { name: /Kafka record.*offset 43/i }));

    expect(
      screen.getByText(
        (_, el) =>
          el?.tagName === 'PRE' &&
          el.textContent === '{\n  "id": 9007199254740993,\n  "name": "o"\n}'
      )
    ).toBeVisible();
  });

  it('explains tombstone records in the inspector', async () => {
    useKafkaStore.setState((state) => ({
      ...state,
      connections: { ...state.connections, [connection.id]: connection },
      messageFilter: 'all',
      searchQuery: '',
    }));
    const user = userEvent.setup();
    render(<MessagesPanel />);

    await user.click(screen.getByRole('button', { name: /Kafka record.*offset 42/i }));

    expect(screen.getByText(/Null value \(tombstone\)/)).toBeVisible();
  });

  it('draws nothing while Admin has the room, and keeps the selected message', async () => {
    useKafkaStore.setState((state) => ({
      ...state,
      connections: { ...state.connections, [connection.id]: connection },
      messageFilter: 'all',
      searchQuery: '',
    }));
    const user = userEvent.setup();
    const panel = (hidden: boolean) => (
      <KafkaMessagesPanel
        hidden={hidden}
        connection={connection}
        paused={false}
        onPausedChange={() => {}}
        compose={null}
      />
    );
    const { container, rerender } = render(panel(false));
    await user.click(screen.getByRole('button', { name: /Kafka record.*offset 42/i }));
    rerender(panel(true));
    expect(container).toBeEmptyDOMElement();
    rerender(panel(false));
    expect(screen.getByRole('region', { name: 'Selected message' })).toBeVisible();
  });

  it('shows message times in the shared 24h clock format, and keeps the log out of the live region', () => {
    useKafkaStore.setState((state) => ({
      ...state,
      connections: { ...state.connections, [connection.id]: connection },
      messageFilter: 'all',
      searchQuery: '',
    }));
    render(<MessagesPanel />);
    expect(screen.getAllByText(formatClockTime(2)).length).toBeGreaterThan(0);
    expect(screen.getByRole('log')).toHaveAttribute('aria-live', 'off');
  });
});

describe('KafkaMessagesPanel message assertions (#936)', () => {
  it('shows the per-record badge, the selected record results and edits the config', async () => {
    const record = {
      ...messages[1]!,
      assertion: {
        status: 'passed',
        tests: [{ name: 'has key', passed: true }],
        errors: [],
      },
    } satisfies KafkaMessage;
    const withResult = { ...connection, messages: [messages[0]!, record] };
    useKafkaStore.setState((state) => ({
      ...state,
      connections: { ...state.connections, [connection.id]: withResult },
      messageFilter: 'all',
      searchQuery: '',
    }));
    const user = userEvent.setup();
    render(<MessagesPanel conn={withResult} />);

    expect(screen.getByTestId('message-assertion-badge')).toHaveTextContent('✓ 1/1');
    await user.click(screen.getByRole('button', { name: /Kafka record.*offset 42/i }));
    expect(screen.getByLabelText('Assertion results')).toHaveTextContent('has key');

    await user.click(screen.getByRole('button', { name: 'Message assertions' }));
    await user.click(screen.getByRole('switch', { name: 'Enable message assertions' }));
    expect(useKafkaStore.getState().connections[connection.id]?.messageAssertion).toEqual({
      enabled: true,
      script: '',
    });
  });
});
