import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { beforeEach, expect, it, vi } from 'vitest';
import { type ConsoleFrame, useConsoleStore } from '@/store/useConsoleStore';
import MessagesTab from '../MessagesTab';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const writeText = vi.fn();
const add = (patch: Partial<Omit<ConsoleFrame, 'id'>> = {}) =>
  useConsoleStore.getState().addFrame({
    protocol: 'websocket',
    direction: 'in',
    payload: 'hello',
    timestamp: 1,
    ...patch,
  });
const row = (name: string | RegExp) => screen.getByRole('button', { name });

beforeEach(() => {
  vi.clearAllMocks();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  useConsoleStore.setState({ frames: [], captureEnabled: true });
});

it('says so when no message has arrived', () => {
  render(<MessagesTab />);
  expect(screen.getByText('No messages yet')).toBeInTheDocument();
});

it('opens a message and copies its payload', async () => {
  add({ label: 'greeting', connectionId: 'c1' });
  render(<MessagesTab />);
  expect(screen.getByText('Select a message to see it in full')).toBeInTheDocument();
  fireEvent.click(row('in websocket message: greeting'));
  expect(screen.getByText('c1')).toBeInTheDocument();
  expect(screen.getByText('5 B')).toBeInTheDocument();
  fireEvent.click(row('Copy message'));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Message copied'));
  expect(writeText).toHaveBeenCalledWith('hello');
  writeText.mockRejectedValue(new Error('denied'));
  fireEvent.click(row('Copy message'));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to copy'));
});

it('gives a size to data messages only, and marks an empty payload', () => {
  add({ direction: 'system', payload: 'Connected' });
  add({ direction: 'out', payload: '' });
  add({ direction: 'in', payload: 'x'.repeat(90), bytes: 2_048 });
  render(<MessagesTab />);
  fireEvent.click(row('system websocket message'));
  expect(screen.queryByText(/\d B$/)).toBeNull();
  fireEvent.click(row('out websocket message'));
  expect(screen.getByText('(empty payload)')).toBeInTheDocument();
  expect(screen.getByText('0 B')).toBeInTheDocument();
  expect(screen.getByText(`${'x'.repeat(80)}…`)).toBeInTheDocument();
  fireEvent.click(row('in websocket message'));
  expect(screen.getByText(/^2(\.0+)? KB$/)).toBeInTheDocument();
});

it('searches payload, label and connection', () => {
  add({ payload: 'alpha' });
  add({ payload: 'beta', label: 'topic-x' });
  add({ payload: 'gamma', connectionId: 'conn-9' });
  render(<MessagesTab />);
  const search = (value: string) =>
    fireEvent.change(screen.getByLabelText('Filter messages'), { target: { value } });
  search('TOPIC');
  expect(screen.getByText('beta')).toBeInTheDocument();
  expect(screen.queryByText('alpha')).toBeNull();
  search('conn-9');
  expect(screen.getByText('gamma')).toBeInTheDocument();
  search('nothing');
  expect(screen.getByText('No matching messages')).toBeInTheDocument();
  expect(row('Export messages')).toBeDisabled();
  fireEvent.click(row('Clear search'));
  expect(screen.getByText('alpha')).toBeInTheDocument();
});

it('groups by connection once there is more than one', () => {
  add({ connectionId: 'c1' });
  render(<MessagesTab />);
  expect(screen.queryByRole('button', { name: 'Group by connection' })).toBeNull();
  act(() => {
    add({ connectionId: 'c1' });
    add();
  });
  fireEvent.click(row('Group by connection'));
  const headings = screen.getAllByRole('heading', { level: 3 });
  expect(headings.map((heading) => heading.textContent)).toEqual(['WSc1', 'WS(no connection)']);
});

it('keeps the active protocol filter reachable after a clear', () => {
  add();
  add({ protocol: 'mqtt', payload: 'reading' });
  render(<MessagesTab />);
  fireEvent.click(row('MQTT'));
  expect(screen.queryByText('hello')).toBeNull();
  act(() => {
    useConsoleStore.getState().clearFrames();
    add();
  });
  expect(screen.getByText('No matching messages')).toBeInTheDocument();
  fireEvent.click(row('All'));
  expect(screen.getByText('hello')).toBeInTheDocument();
});
