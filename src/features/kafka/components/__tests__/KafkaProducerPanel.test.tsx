import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ComponentProps, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Tabs } from '@/components/ui/tabs';
import { type KafkaConnection, useKafkaStore } from '../../store/useKafkaStore';
import { KafkaProducerPanel, type ProducerMode } from '../KafkaProducerPanel';

/** Holds what KafkaClient holds: the mode and the records of the other modes. */
function Panel(
  props: Omit<
    ComponentProps<typeof KafkaProducerPanel>,
    'mode' | 'onModeChange' | 'recordsJson' | 'onRecordsJsonChange'
  >
) {
  const [mode, setMode] = useState<ProducerMode>('single');
  const [recordsJson, setRecordsJson] = useState('[]');
  return (
    <KafkaProducerPanel
      {...props}
      mode={mode}
      onModeChange={setMode}
      recordsJson={recordsJson}
      onRecordsJsonChange={setRecordsJson}
    />
  );
}

const api = vi.hoisted(() => ({
  produceBatch: vi.fn(),
  openProducerStream: vi.fn(),
  writeProducerStream: vi.fn(),
  closeProducerStream: vi.fn(),
  beginTransaction: vi.fn(),
  endTransaction: vi.fn(),
}));

vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/platform')>()),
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
      onProduce?: () => void;
    } = {}
  ) => {
    const noop = vi.fn();
    const panel = (target: KafkaConnection) => (
      <Tabs value="produce">
        <Panel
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
          onProduce={overrides.onProduce ?? noop}
        />
      </Tabs>
    );
    const view = render(panel(overrides.connection ?? connection));
    return { ...view, switchTo: (target: KafkaConnection) => view.rerender(panel(target)) };
  };

  it('produces with Ctrl/Cmd+Enter from the value field only when it can (S10)', () => {
    const onProduce = vi.fn();
    const { unmount } = renderPanel({ onProduce });
    const value = screen.getByRole('textbox', { name: 'Kafka message value' });
    fireEvent.keyDown(value, { key: 'Enter' });
    expect(onProduce).not.toHaveBeenCalled();
    fireEvent.keyDown(value, { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(value, { key: 'Enter', metaKey: true });
    expect(onProduce).toHaveBeenCalledTimes(2);
    unmount();
    const offline = vi.fn();
    renderPanel({ onProduce: offline, connection: { ...connection, status: 'disconnected' } });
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

    await user.click(screen.getByRole('radio', { name: 'Batch' }));
    await user.click(screen.getByRole('button', { name: 'Produce batch' }));

    expect(screen.getByRole('button', { name: 'Produce batch' })).toBeDisabled();
    await user.click(screen.getByRole('radio', { name: 'Transaction' }));
    expect(screen.getByRole('button', { name: 'Begin transaction' })).toBeDisabled();
    await user.click(screen.getByRole('radio', { name: 'Stream' }));
    expect(screen.getByRole('button', { name: 'Open stream' })).toBeDisabled();

    finishBatch?.({ success: true });
    await user.click(screen.getByRole('radio', { name: 'Transaction' }));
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

    await user.click(screen.getByRole('radio', { name: 'Stream' }));
    fireEvent.change(screen.getByLabelText('Kafka records'), {
      target: { value: '[{"topic":"orders","value":{"encoding":"utf8","data":"one"}}]' },
    });
    await user.click(screen.getByRole('button', { name: 'Open stream' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close stream' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Write to stream' }));
    await waitFor(() => expect(api.writeProducerStream).toHaveBeenCalled());
    await user.click(screen.getByRole('button', { name: 'Close stream' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open stream' })).toBeEnabled());

    await user.click(screen.getByRole('radio', { name: 'Transaction' }));
    await user.click(screen.getByRole('button', { name: 'Begin transaction' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Commit transaction' })).toBeEnabled()
    );
    await user.click(screen.getByRole('button', { name: 'Add batch to transaction' }));
    await waitFor(() => expect(api.produceBatch).toHaveBeenCalled());
    await user.click(screen.getByRole('button', { name: 'Commit transaction' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Begin transaction' })).toBeEnabled()
    );
    await user.click(screen.getByRole('button', { name: 'Begin transaction' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Abort transaction' })).toBeEnabled()
    );
    await user.click(screen.getByRole('button', { name: 'Abort transaction' }));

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
    await user.click(screen.getByRole('radio', { name: 'Transaction' }));
    await user.click(screen.getByRole('button', { name: 'Begin transaction' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Commit transaction' })).toBeEnabled()
    );
    unmount();

    const again = renderPanel();
    await user.click(screen.getByRole('radio', { name: 'Transaction' }));
    expect(screen.getByRole('button', { name: 'Commit transaction' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Begin transaction' })).toBeNull();

    // The main process aborts it with the connection.
    useKafkaStore.getState().updateStatus(connection.id, 'disconnected');
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Commit transaction' })).toBeNull()
    );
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

    await user.click(screen.getByRole('radio', { name: 'Stream' }));
    fireEvent.change(screen.getByLabelText('Kafka records'), {
      target: {
        value:
          '[{"topic":"orders","value":{"encoding":"utf8","data":"one"}},{"topic":"orders","value":{"encoding":"utf8","data":"two"}}]',
      },
    });
    await user.click(screen.getByRole('button', { name: 'Open stream' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close stream' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Write to stream' }));

    const status = await screen.findByRole('status');
    await waitFor(() =>
      expect(status).toHaveTextContent(
        '1 of 2 records are queued. They are sent as the stream drains.'
      )
    );
    expect(status).not.toHaveTextContent('Operation completed');
  });

  it('pluralises the stream write summary', async () => {
    api.openProducerStream.mockResolvedValueOnce({ success: true });
    api.writeProducerStream.mockResolvedValueOnce({ success: true, accepted: true });
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByRole('radio', { name: 'Stream' }));
    fireEvent.change(screen.getByLabelText('Kafka records'), {
      target: { value: '[{"topic":"orders","value":{"encoding":"utf8","data":"one"}}]' },
    });
    await user.click(screen.getByRole('button', { name: 'Open stream' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close stream' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Write to stream' }));
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('1 record written to the stream.')
    );
  });

  it('marks the stream closed even when closing reports a failure', async () => {
    api.openProducerStream.mockResolvedValueOnce({ success: true });
    api.closeProducerStream.mockResolvedValueOnce({ success: false, error: 'flush failed' });
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByRole('radio', { name: 'Stream' }));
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

    await user.click(screen.getByRole('radio', { name: 'Stream' }));
    await user.click(screen.getByRole('button', { name: 'Open stream' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(message));
    expect(screen.getByRole('button', { name: 'Open stream' })).toBeEnabled();
  });

  it('reports invalid stream batch JSON without writing a record', async () => {
    api.openProducerStream.mockResolvedValueOnce({ success: true });
    api.writeProducerStream.mockClear();
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByRole('radio', { name: 'Stream' }));
    fireEvent.change(screen.getByLabelText('Kafka records'), {
      target: { value: '{' },
    });
    await user.click(screen.getByRole('button', { name: 'Open stream' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close stream' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Write to stream' }));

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

    // -1 is the only choice for an idempotent producer.
    expect(screen.getByLabelText('Acks')).toBeDisabled();
    expect(screen.getByLabelText('Acks')).toHaveTextContent('-1');
    for (const label of ['Acks', 'Value format', 'Value schema', 'Key schema']) {
      expect(screen.getByLabelText(`About ${label}`)).toBeInTheDocument();
    }
    expect(screen.getByLabelText('Value schema ID')).toHaveValue(1);
    expect(screen.getByLabelText('Key schema ID')).toHaveValue(2);
    expect(screen.getByRole('alert')).toHaveTextContent('Malformed payload');
    expect(screen.getByLabelText('Kafka message value')).toBeDisabled();
    expect(screen.getByRole('switch', { name: 'Send a null value (tombstone)' })).toBeChecked();
    expect(screen.getByRole('note')).toHaveTextContent('treat a null value as a delete');
  });

  it('says nothing about deletes while the value is not null', () => {
    renderPanel();
    expect(screen.queryByText(/treat a null value as a delete/)).toBeNull();
  });

  it('presents each producer workflow as an explicit mode', async () => {
    const user = userEvent.setup();
    renderPanel();

    expect(screen.getByRole('radio', { name: 'Single record' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    await user.click(screen.getByRole('radio', { name: 'Batch' }));
    expect(screen.getByRole('button', { name: 'Produce batch' })).toBeVisible();
    expect(await screen.findByLabelText('Kafka records')).toHaveAttribute('data-editor', 'monaco');
    expect(screen.getByLabelText('Kafka records')).toHaveAttribute('data-language', 'json');
    await user.click(screen.getByRole('radio', { name: 'Stream' }));
    expect(screen.getByRole('button', { name: 'Open stream' })).toBeVisible();
    await user.click(screen.getByRole('radio', { name: 'Transaction' }));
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
    await user.click(screen.getByRole('radio', { name: /transaction/i }));
    await user.click(screen.getByRole('button', { name: 'Begin transaction' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Commit transaction' })).toBeEnabled()
    );

    switchTo({ ...connection, id: 'connection-2' });
    expect(screen.queryByRole('button', { name: 'Commit transaction' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Begin transaction' })).toBeEnabled();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();

    switchTo(connection);
    await user.click(screen.getByRole('button', { name: 'Commit transaction' }));
    expect(api.endTransaction).toHaveBeenCalledWith({
      connectionId: connection.id,
      action: 'commit',
    });
  });

  it('says why a mode is blocked by what another one left open', async () => {
    api.openProducerStream.mockResolvedValueOnce({ success: true });
    api.closeProducerStream.mockResolvedValueOnce({ success: true });
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('radio', { name: 'Stream' }));
    await user.click(screen.getByRole('button', { name: 'Open stream' }));
    await screen.findByRole('button', { name: 'Close stream' });
    await user.click(screen.getByRole('radio', { name: 'Transaction' }));
    expect(screen.getByRole('status')).toHaveTextContent('Close the open stream first.');
    expect(screen.getByRole('button', { name: 'Begin transaction' })).toBeDisabled();
  });

  it('keeps the typed records while another mode is open', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('radio', { name: 'Batch' }));
    fireEvent.change(await screen.findByLabelText('Kafka records'), {
      target: { value: '[{"topic":"orders"}]' },
    });
    await user.click(screen.getByRole('radio', { name: 'Single record' }));
    await user.click(screen.getByRole('radio', { name: 'Stream' }));
    expect(await screen.findByLabelText('Kafka records')).toHaveValue('[{"topic":"orders"}]');
  });

  it('runs the main action of the batch mode with Ctrl+Enter', async () => {
    api.produceBatch.mockClear().mockResolvedValue({ success: true });
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('radio', { name: 'Batch' }));
    fireEvent.keyDown(await screen.findByLabelText('Kafka records'), {
      key: 'Enter',
      ctrlKey: true,
    });
    await waitFor(() => expect(api.produceBatch).toHaveBeenCalledOnce());
  });
});
