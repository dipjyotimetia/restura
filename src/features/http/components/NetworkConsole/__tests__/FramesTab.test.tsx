import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { beforeEach, expect, it, vi } from 'vitest';
import { type ConsoleFrame, useConsoleStore } from '@/store/useConsoleStore';
import FramesTab from '../FramesTab';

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

it('says so when no frame has arrived', () => {
  render(<FramesTab />);
  expect(screen.getByText('No frames yet')).toBeInTheDocument();
});

it('opens a frame and copies its payload', async () => {
  add({ label: 'greeting', connectionId: 'c1' });
  render(<FramesTab />);
  expect(screen.getByText('Select a frame to view its payload')).toBeInTheDocument();
  fireEvent.click(row('in websocket frame: greeting'));
  expect(screen.getByText('connection: c1')).toBeInTheDocument();
  expect(screen.getByText('5 B')).toBeInTheDocument();
  fireEvent.click(row('Copy'));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Frame copied'));
  expect(writeText).toHaveBeenCalledWith('hello');
  writeText.mockRejectedValue(new Error('denied'));
  fireEvent.click(row('Copy'));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to copy'));
});

it('gives a size to data frames only, and marks an empty payload', () => {
  add({ direction: 'system', payload: 'Connected' });
  add({ direction: 'out', payload: '' });
  add({ direction: 'in', payload: 'x'.repeat(90), bytes: 2_048 });
  render(<FramesTab />);
  fireEvent.click(row('system websocket frame'));
  expect(screen.queryByText(/\d B$/)).toBeNull();
  fireEvent.click(row('out websocket frame'));
  expect(screen.getByText('(empty payload)')).toBeInTheDocument();
  expect(screen.getByText('0 B')).toBeInTheDocument();
  expect(screen.getByText(`${'x'.repeat(80)}…`)).toBeInTheDocument();
  fireEvent.click(row('in websocket frame'));
  expect(screen.getByText(/^2(\.0+)? KB$/)).toBeInTheDocument();
});

it('searches payload, label and connection', () => {
  add({ payload: 'alpha' });
  add({ payload: 'beta', label: 'topic-x' });
  add({ payload: 'gamma', connectionId: 'conn-9' });
  render(<FramesTab />);
  const search = (value: string) =>
    fireEvent.change(screen.getByPlaceholderText('Filter frames...'), { target: { value } });
  search('TOPIC');
  expect(screen.getByText('beta')).toBeInTheDocument();
  expect(screen.queryByText('alpha')).toBeNull();
  search('conn-9');
  expect(screen.getByText('gamma')).toBeInTheDocument();
  search('nothing');
  expect(screen.getByText('No matching frames')).toBeInTheDocument();
  expect(row('Export frames')).toBeDisabled();
  fireEvent.click(row('Clear search'));
  expect(screen.getByText('alpha')).toBeInTheDocument();
});

it('groups by connection once there is more than one', () => {
  add({ connectionId: 'c1' });
  render(<FramesTab />);
  expect(screen.queryByRole('button', { name: 'Group by connection' })).toBeNull();
  act(() => {
    add({ connectionId: 'c1' });
    add();
  });
  fireEvent.click(row('Group by connection'));
  const headings = screen.getAllByRole('heading', { level: 3 });
  expect(headings.map((heading) => heading.textContent)).toEqual(['WSc12', 'WS(no connection)1']);
});

it('keeps the active protocol filter reachable after a clear', () => {
  add();
  add({ protocol: 'mqtt', payload: 'reading' });
  render(<FramesTab />);
  fireEvent.click(row('MQTT'));
  expect(screen.queryByText('hello')).toBeNull();
  act(() => {
    useConsoleStore.getState().clearFrames();
    add();
  });
  expect(screen.getByText('No matching frames')).toBeInTheDocument();
  fireEvent.click(row('All'));
  expect(screen.getByText('hello')).toBeInTheDocument();
});
