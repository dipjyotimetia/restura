import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KafkaConnection } from '../../store/useKafkaStore';
import { KafkaAdminPanel } from '../KafkaAdminPanel';

const manager = vi.hoisted(() => ({
  listTopics: vi.fn(),
  listGroups: vi.fn(),
  createTopic: vi.fn(),
  deleteTopic: vi.fn(),
  inspectGroup: vi.fn(),
  deleteGroup: vi.fn(),
  inspectTopic: vi.fn(),
}));

vi.mock('@/features/kafka/lib/kafkaManager', () => ({
  kafkaManager: manager,
}));

vi.mock('../KafkaAdvancedAdmin', () => ({
  KafkaAdvancedAdmin: () => null,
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
  idempotent: false,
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

describe('KafkaAdminPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    manager.listTopics.mockResolvedValue({
      ok: true,
      topics: ['orders', 'payments', 'audit'],
    });
    manager.listGroups.mockResolvedValue({
      ok: true,
      groups: [{ id: 'orders-workers', state: 'STABLE', protocolType: 'consumer' }],
    });
    manager.inspectTopic.mockResolvedValue({
      ok: true,
      partitions: [{ partition: 0, low: '0', high: '7', count: '7' }],
      config: [],
    });
    manager.inspectGroup.mockResolvedValue({ ok: false, error: 'not found' });
    manager.createTopic.mockResolvedValue({ ok: true });
    manager.deleteTopic.mockResolvedValue({ ok: true });
  });

  it('lists and filters topics with a meaningful no-match state', async () => {
    const user = userEvent.setup();
    render(<KafkaAdminPanel connection={connection} />);

    await user.click(screen.getByRole('button', { name: 'List topics' }));

    const filter = await screen.findByRole('searchbox', { name: 'Filter topics' });
    await user.type(filter, 'pay');
    expect(screen.getByText('payments')).toBeVisible();
    expect(screen.queryByText('orders')).not.toBeInTheDocument();

    await user.clear(filter);
    await user.type(filter, 'missing');
    expect(screen.getByText('No topics match “missing”.')).toBeVisible();
  });

  it('uses explicit topic field labels and destructive delete affordances', async () => {
    const user = userEvent.setup();
    render(<KafkaAdminPanel connection={connection} />);

    expect(screen.getByLabelText('Topic name')).toBeVisible();
    expect(screen.getByLabelText('Partitions')).toBeVisible();
    expect(screen.getByLabelText('Replication factor')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'List topics' }));
    const deleteButton = await screen.findByRole('button', { name: 'Delete topic orders' });
    expect(deleteButton).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Inspect topic orders' })).toBeVisible();
  });

  it('frees the panel again when an operation is refused', async () => {
    manager.createTopic.mockResolvedValueOnce({ ok: false, error: 'topic: Invalid topic name' });
    const user = userEvent.setup();
    render(<KafkaAdminPanel connection={connection} />);
    await user.type(screen.getByLabelText('Topic name'), 'bad topic');
    await user.click(screen.getByRole('button', { name: 'Create topic' }));

    expect(await screen.findByText('topic: Invalid topic name')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Create topic' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'List topics' })).toBeEnabled();
  });

  it('announces topic loading while discovery is in flight', async () => {
    manager.listTopics.mockReturnValueOnce(new Promise(() => {}));
    const user = userEvent.setup();
    render(<KafkaAdminPanel connection={connection} />);

    await user.click(screen.getByRole('button', { name: 'List topics' }));

    expect(screen.getByRole('status')).toHaveTextContent('Loading topics');
  });

  it('creates and deletes topics through confirmation, then discovers consumer groups', async () => {
    const user = userEvent.setup();
    render(<KafkaAdminPanel connection={connection} />);

    await user.type(screen.getByLabelText('Topic name'), 'new-orders');
    await user.clear(screen.getByLabelText('Partitions'));
    await user.type(screen.getByLabelText('Partitions'), '0');
    await user.clear(screen.getByLabelText('Replication factor'));
    await user.type(screen.getByLabelText('Replication factor'), 'invalid');
    await user.click(screen.getByRole('button', { name: 'Create topic' }));
    await waitFor(() =>
      expect(manager.createTopic).toHaveBeenCalledWith({
        connectionId: connection.id,
        topic: 'new-orders',
        partitions: 1,
        replicationFactor: 1,
      })
    );

    await user.click(await screen.findByRole('button', { name: 'Delete topic orders' }));
    await user.click(screen.getByRole('button', { name: 'Delete topic' }));
    await waitFor(() => expect(manager.deleteTopic).toHaveBeenCalledWith(connection.id, 'orders'));

    await user.click(screen.getByRole('button', { name: 'List groups' }));
    expect(await screen.findByText('orders-workers')).toBeVisible();
    expect(screen.getByText('Stable')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Inspect group orders-workers' }));
    expect(screen.getByRole('region', { name: 'Group orders-workers' })).toBeVisible();
  });

  it('surfaces native topic and group errors without stale loading state', async () => {
    manager.listTopics.mockResolvedValueOnce({ ok: false, error: 'topic lookup failed' });
    manager.listGroups.mockResolvedValueOnce({ ok: false, error: 'group lookup failed' });
    const user = userEvent.setup();
    render(<KafkaAdminPanel connection={connection} />);

    await user.click(screen.getByRole('button', { name: 'List topics' }));
    expect(await screen.findByText('topic lookup failed')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'List groups' }));
    expect(await screen.findByText('group lookup failed')).toBeVisible();
  });

  it('disarms a pending group delete when another group is inspected', async () => {
    manager.listGroups.mockResolvedValue({
      ok: true,
      groups: ['alpha', 'beta'].map((id) => ({ id, state: 'EMPTY', protocolType: 'consumer' })),
    });
    manager.inspectGroup.mockImplementation(async (_connectionId: string, groupId: string) => ({
      ok: true,
      group: { groupId, state: 'EMPTY', protocolType: '', protocol: '', members: [] },
      offsets: [],
    }));
    const user = userEvent.setup();
    render(<KafkaAdminPanel connection={connection} />);
    await user.click(screen.getByRole('button', { name: 'List groups' }));
    await user.click(await screen.findByRole('button', { name: 'Inspect group alpha' }));
    await user.click(await screen.findByRole('button', { name: 'Delete group' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Delete group "alpha"?');

    await user.click(screen.getByRole('button', { name: 'Inspect group beta' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(manager.deleteGroup).not.toHaveBeenCalled();
  });

  it('opens a topic under its own row, and closes it with the same row', async () => {
    const user = userEvent.setup();
    render(<KafkaAdminPanel connection={connection} />);
    await user.click(screen.getByRole('button', { name: 'List topics' }));
    const row = await screen.findByRole('button', { name: 'Inspect topic orders' });
    await user.click(row);
    expect(row).toHaveAttribute('aria-expanded', 'true');
    const inspector = screen.getByRole('region', { name: 'Topic orders' });
    expect(row.closest('li')).toContainElement(inspector);
    await user.click(row);
    expect(screen.queryByRole('region', { name: 'Topic orders' })).toBeNull();
  });

  it('caps a long topic list and shows the rest on demand', async () => {
    manager.listTopics.mockResolvedValue({
      ok: true,
      topics: Array.from({ length: 60 }, (_, i) => `topic-${String(i).padStart(2, '0')}`),
    });
    const user = userEvent.setup();
    render(<KafkaAdminPanel connection={connection} />);
    await user.click(screen.getByRole('button', { name: 'List topics' }));
    const list = await screen.findByRole('list', { name: 'Kafka topics' });
    expect(list.children).toHaveLength(50);
    await user.click(screen.getByRole('button', { name: 'Show 10 more' }));
    expect(list.children).toHaveLength(60);
  });

  it('keeps what it listed while it is closed', async () => {
    const user = userEvent.setup();
    const { container, rerender } = render(<KafkaAdminPanel connection={connection} />);
    await user.click(screen.getByRole('button', { name: 'List topics' }));
    await screen.findByText('payments');
    rerender(<KafkaAdminPanel hidden connection={connection} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<KafkaAdminPanel connection={connection} />);
    expect(screen.getByText('payments')).toBeVisible();
    expect(manager.listTopics).toHaveBeenCalledOnce();
  });
});
