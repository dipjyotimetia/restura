import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Tabs } from '@/components/ui/tabs';
import { type KafkaConnection, useKafkaStore } from '../../store/useKafkaStore';
import { KafkaProducerPanel } from '../KafkaProducerPanel';

const api = vi.hoisted(() => ({
  produceBatch: vi.fn(),
  openProducerStream: vi.fn(),
  writeProducerStream: vi.fn(),
  closeProducerStream: vi.fn(),
  beginTransaction: vi.fn(),
  endTransaction: vi.fn(),
}));

vi.mock('@/lib/shared/platform', () => ({
  getElectronAPI: () => ({ kafka: api }),
}));

vi.mock('@/components/shared/CodeEditor', () => ({
  default: ({
    value,
    onChange,
    language,
    ariaLabel,
  }: {
    value: string;
    onChange?: (value: string) => void;
    language?: string;
    ariaLabel?: string;
  }) => (
    <textarea
      aria-label={ariaLabel}
      data-editor="monaco"
      data-language={language}
      value={value}
      onChange={(event) => onChange?.(event.target.value)}
    />
  ),
}));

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
  idempotent: true,
  transactionalId: 'restura-test-transaction',
  consumer: {
    groupId: 'restura-test',
    topics: [],
    fromBeginning: false,
    mode: 'committed',
    fallbackMode: 'latest',
    commitPolicy: 'auto',
    isolation: 'read-uncommitted',
    groupProtocol: 'classic',
    status: 'idle',
  },
  messages: [],
  createdAt: 0,
};

describe('KafkaProducerPanel', () => {
  // Producer sessions outlive the panel; closing the connection drops them.
  afterEach(() => {
    cleanup();
    useKafkaStore.setState({ connections: { [connection.id]: connection } });
    useKafkaStore.setState({ connections: {} });
  });

  const renderPanel = (
    overrides: {
      connection?: KafkaConnection;
      produceValueEncoding?: 'utf8' | 'base64' | 'json';
      produceSchemaId?: string;
      produceKeySchemaId?: string;
      produceError?: string | null;
      produceTombstone?: boolean;
      onPublish?: () => void;
    } = {}
  ) => {
    const noop = vi.fn();
    const panel = (target: KafkaConnection) => (
      <Tabs value="produce">
        <KafkaProducerPanel
          connection={target}
          updateConnection={noop}
          produceKey=""
          setProduceKey={noop}
          produceKeyEncoding="utf8"
          setProduceKeyEncoding={noop}
          produceValue=""
          setProduceValue={noop}
          produceValueEncoding={overrides.produceValueEncoding ?? 'utf8'}
          setProduceValueEncoding={noop}
          produceHeaders={[]}
          setProduceHeaders={noop}
          producePartition=""
          setProducePartition={noop}
          produceSchemaId={overrides.produceSchemaId ?? ''}
          setProduceSchemaId={noop}
          produceKeySchemaId={overrides.produceKeySchemaId ?? ''}
          setProduceKeySchemaId={noop}
          produceValueSubject={null}
          setProduceValueSubject={noop}
          produceKeySubject={null}
          setProduceKeySubject={noop}
          produceError={overrides.produceError ?? null}
          produceTombstone={overrides.produceTombstone ?? false}
          setProduceTombstone={noop}
          onPublish={overrides.onPublish ?? noop}
        />
      </Tabs>
    );
    const view = render(panel(overrides.connection ?? connection));
    return { ...view, switchTo: (target: KafkaConnection) => view.rerender(panel(target)) };
  };

  it('produces with Ctrl/Cmd+Enter from the value field only when it can (S10)', () => {
    const onPublish = vi.fn();
    const { unmount } = renderPanel({ onPublish });
    const value = screen.getByRole('textbox', { name: 'Kafka message value' });
    fireEvent.keyDown(value, { key: 'Enter' });
    expect(onPublish).not.toHaveBeenCalled();
    fireEvent.keyDown(value, { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(value, { key: 'Enter', metaKey: true });
    expect(onPublish).toHaveBeenCalledTimes(2);
    unmount();
    const offline = vi.fn();
    renderPanel({ onPublish: offline, connection: { ...connection, status: 'disconnected' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Kafka message value' }), {
      key: 'Enter',
      ctrlKey: true,
    });
    expect(offline).not.toHaveBeenCalled();
  });

  it('serializes producer session operations while a native request is in flight', async () => {
    let finishBatch: ((result: { success: boolean }) => void) | undefined;
    api.produceBatch.mockReturnValueOnce(
      new Promise<{ success: boolean }>((resolve) => {
        finishBatch = resolve;
      })
    );
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByRole('tab', { name: 'Batch' }));
    await user.click(screen.getByRole('button', { name: 'Publish batch' }));

    expect(screen.getByRole('button', { name: 'Publish batch' })).toBeDisabled();
    await user.click(screen.getByRole('tab', { name: 'Transaction' }));
    expect(screen.getByRole('button', { name: 'Begin transaction' })).toBeDisabled();
    await user.click(screen.getByRole('tab', { name: 'Stream' }));
    expect(screen.getByRole('button', { name: 'Open stream' })).toBeDisabled();

    finishBatch?.({ success: true });
    await user.click(screen.getByRole('tab', { name: 'Transaction' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Begin transaction' })).toBeEnabled()
    );
  });

  it('drives native stream and transaction sessions in sequence', async () => {
    api.openProducerStream.mockResolvedValueOnce({ success: true });
    api.writeProducerStream.mockResolvedValueOnce({ success: true });
    api.closeProducerStream.mockResolvedValueOnce({ success: true });
    api.beginTransaction.mockResolvedValue({ success: true, transactionId: 'txn-1' });
    api.endTransaction.mockResolvedValue({ success: true });
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByRole('tab', { name: 'Stream' }));
    fireEvent.change(screen.getByLabelText('Kafka typed record batch'), {
      target: { value: '[{"topic":"orders","value":{"encoding":"utf8","data":"one"}}]' },
    });
    await user.click(screen.getByRole('button', { name: 'Open stream' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close stream' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Write batch to stream' }));
    await waitFor(() => expect(api.writeProducerStream).toHaveBeenCalled());
    await user.click(screen.getByRole('button', { name: 'Close stream' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open stream' })).toBeEnabled());

    await user.click(screen.getByRole('tab', { name: 'Transaction' }));
    await user.click(screen.getByRole('button', { name: 'Begin transaction' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Commit' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Send batch in transaction' }));
    await waitFor(() => expect(api.produceBatch).toHaveBeenCalled());
    await user.click(screen.getByRole('button', { name: 'Commit' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Begin transaction' })).toBeEnabled()
    );
    await user.click(screen.getByRole('button', { name: 'Begin transaction' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Abort' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Abort' }));

    expect(api.openProducerStream).toHaveBeenCalled();
    expect(api.closeProducerStream).toHaveBeenCalled();
    expect(api.endTransaction).toHaveBeenCalledWith({
      connectionId: connection.id,
      action: 'abort',
    });
  });

  it('still offers to commit an open transaction after the panel was unmounted', async () => {
    api.beginTransaction.mockResolvedValue({ success: true, transactionId: 'txn-1' });
    const user = userEvent.setup();
    useKafkaStore.setState({
      connections: { [connection.id]: { ...connection, status: 'connected' } },
    });
    // Leaving for an HTTP tab unmounts the panel; the broker keeps the transaction.
    const { unmount } = renderPanel();
    await user.click(screen.getByRole('tab', { name: 'Transaction' }));
    await user.click(screen.getByRole('button', { name: 'Begin transaction' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Commit' })).toBeEnabled());
    unmount();

    const again = renderPanel();
    await user.click(screen.getByRole('tab', { name: 'Transaction' }));
    expect(screen.getByRole('button', { name: 'Commit' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Begin transaction' })).toBeDisabled();

    // The main process aborts it with the connection.
    useKafkaStore.getState().updateStatus(connection.id, 'disconnected');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Commit' })).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Begin transaction' })).toBeEnabled();
    again.unmount();
  });

  it('reports stream backpressure instead of "Operation completed"', async () => {
    api.openProducerStream.mockResolvedValueOnce({ success: true });
    api.writeProducerStream
      .mockResolvedValueOnce({ success: true, accepted: true })
      .mockResolvedValueOnce({ success: true, accepted: false });
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByRole('tab', { name: 'Stream' }));
    fireEvent.change(screen.getByLabelText('Kafka typed record batch'), {
      target: {
        value:
          '[{"topic":"orders","value":{"encoding":"utf8","data":"one"}},{"topic":"orders","value":{"encoding":"utf8","data":"two"}}]',
      },
    });
    await user.click(screen.getByRole('button', { name: 'Open stream' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close stream' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Write batch to stream' }));

    const status = await screen.findByRole('status');
    await waitFor(() =>
      expect(status).toHaveTextContent(
        'Backpressure: 1 of 2 records queued; they send as the stream drains.'
      )
    );
    expect(status).not.toHaveTextContent('Operation completed');
  });

  it('pluralises the stream write summary', async () => {
    api.openProducerStream.mockResolvedValueOnce({ success: true });
    api.writeProducerStream.mockResolvedValueOnce({ success: true, accepted: true });
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByRole('tab', { name: 'Stream' }));
    fireEvent.change(screen.getByLabelText('Kafka typed record batch'), {
      target: { value: '[{"topic":"orders","value":{"encoding":"utf8","data":"one"}}]' },
    });
    await user.click(screen.getByRole('button', { name: 'Open stream' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close stream' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Write batch to stream' }));
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('1 record written to the stream.')
    );
  });

  it('marks the stream closed even when closing reports a failure', async () => {
    api.openProducerStream.mockResolvedValueOnce({ success: true });
    api.closeProducerStream.mockResolvedValueOnce({ success: false, error: 'flush failed' });
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByRole('tab', { name: 'Stream' }));
    await user.click(screen.getByRole('button', { name: 'Open stream' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close stream' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Close stream' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open stream' })).toBeEnabled());
    expect(screen.getByRole('status')).toHaveTextContent('flush failed');
  });

  it.each([
    ['a failure without a reason', () => Promise.resolve({ success: false }), 'Operation failed.'],
    ['a thrown Error', () => Promise.reject(new Error('bridge gone')), 'bridge gone'],
    ['a thrown string', () => Promise.reject('socket closed'), 'socket closed'],
  ])('reports %s and lets the user try again', async (_case, outcome, message) => {
    api.openProducerStream.mockImplementationOnce(outcome);
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByRole('tab', { name: 'Stream' }));
    await user.click(screen.getByRole('button', { name: 'Open stream' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(message));
    expect(screen.getByRole('button', { name: 'Open stream' })).toBeEnabled();
  });

  it('reports invalid stream batch JSON without writing a record', async () => {
    api.openProducerStream.mockResolvedValueOnce({ success: true });
    api.writeProducerStream.mockClear();
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByRole('tab', { name: 'Stream' }));
    fireEvent.change(screen.getByLabelText('Kafka typed record batch'), {
      target: { value: '{' },
    });
    await user.click(screen.getByRole('button', { name: 'Open stream' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close stream' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Write batch to stream' }));

    expect(await screen.findByRole('status')).toHaveTextContent(/JSON/);
    expect(api.writeProducerStream).not.toHaveBeenCalled();
  });

  it('renders encoding, registry, tombstone, idempotence, and error guidance', () => {
    renderPanel({
      connection: {
        ...connection,
        registry: { url: 'https://registry.example.test' },
      },
      produceValueEncoding: 'base64',
      produceSchemaId: '1',
      produceKeySchemaId: '2',
      produceError: 'Malformed payload',
      produceTombstone: true,
    });

    expect(screen.getByText('Locked to -1 by idempotent mode.')).toBeVisible();
    expect(screen.getByText(/Sent as exact decoded bytes/)).toBeVisible();
    expect(screen.getByText(/Value is parsed as JSON/)).toBeVisible();
    expect(screen.getByText(/Key is parsed as JSON/)).toBeVisible();
    expect(screen.getByText('Malformed payload')).toBeVisible();
    expect(screen.getByLabelText('Kafka message value')).toBeDisabled();
    expect(screen.getByText(/Kafka receives a null value/)).toBeVisible();
  });

  it('presents each producer workflow as an explicit mode', async () => {
    const user = userEvent.setup();
    renderPanel();

    expect(screen.getByRole('tab', { name: 'Single record' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await user.click(screen.getByRole('tab', { name: 'Batch' }));
    expect(screen.getByRole('button', { name: 'Publish batch' })).toBeVisible();
    expect(await screen.findByLabelText('Kafka typed record batch')).toHaveAttribute(
      'data-editor',
      'monaco'
    );
    expect(screen.getByLabelText('Kafka typed record batch')).toHaveAttribute(
      'data-language',
      'json'
    );
    await user.click(screen.getByRole('tab', { name: 'Stream' }));
    expect(screen.getByRole('button', { name: 'Open stream' })).toBeVisible();
    await user.click(screen.getByRole('tab', { name: 'Transaction' }));
    expect(screen.getByRole('button', { name: 'Begin transaction' })).toBeVisible();
  });

  it('uses Monaco when a single-record value is structured JSON', async () => {
    renderPanel({ produceValueEncoding: 'json' });

    expect(await screen.findByLabelText('Kafka message value')).toHaveAttribute(
      'data-editor',
      'monaco'
    );
    expect(screen.getByLabelText('Kafka message value')).toHaveAttribute('data-language', 'json');
  });

  it('keeps an open transaction with its own connection across tab switches', async () => {
    api.beginTransaction.mockResolvedValue({ success: true });
    api.endTransaction.mockClear().mockResolvedValue({ success: true });
    const user = userEvent.setup();
    const { switchTo } = renderPanel();
    await user.click(screen.getByRole('tab', { name: /transaction/i }));
    await user.click(screen.getByRole('button', { name: 'Begin transaction' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Commit' })).toBeEnabled());

    switchTo({ ...connection, id: 'connection-2' });
    expect(screen.getByRole('button', { name: 'Commit' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Begin transaction' })).toBeEnabled();
    expect(screen.queryByRole('status')).toBeNull();

    switchTo(connection);
    await user.click(screen.getByRole('button', { name: 'Commit' }));
    expect(api.endTransaction).toHaveBeenCalledWith({
      connectionId: connection.id,
      action: 'commit',
    });
  });
});
