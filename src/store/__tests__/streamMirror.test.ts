import { beforeEach, expect, it } from 'vitest';
import { mirrorSubscriptionMessage } from '@/features/graphql/lib/graphqlConsoleMirror';
import { mirrorStreamMessage } from '@/store/streamMirror';
import { useConsoleStore } from '@/store/useConsoleStore';
import { useStreamTimelineStore } from '@/store/useStreamTimelineStore';

beforeEach(() => {
  useConsoleStore.setState({ frames: [], captureEnabled: true });
  useStreamTimelineStore.getState().clear();
});

const events = () => {
  useStreamTimelineStore.getState().flush();
  return useStreamTimelineStore.getState().events;
};

it('writes one stream message to both Frames and Timeline', () => {
  mirrorStreamMessage({
    protocol: 'grpc',
    connectionId: 'c1',
    direction: 'in',
    label: 'Echo/Ping',
    payload: 'héllo',
  });
  expect(useConsoleStore.getState().frames).toMatchObject([
    { protocol: 'grpc', connectionId: 'c1', label: 'Echo/Ping', bytes: 6 },
  ]);
  expect(events()).toMatchObject([{ protocol: 'grpc', kind: 'message', size: 6 }]);
});

it('records nothing in either tab while capture is paused', () => {
  useConsoleStore.getState().setCaptureEnabled(false);
  mirrorStreamMessage({ protocol: 'grpc', connectionId: 'c1', direction: 'in', payload: 'x' });
  expect(useConsoleStore.getState().frames).toHaveLength(0);
  expect(events()).toHaveLength(0);
});

it('follows a GraphQL subscription from connect to cancel', () => {
  const send = (message: Parameters<typeof mirrorSubscriptionMessage>[3]) =>
    mirrorSubscriptionMessage('g1', 'Ticks', '{{base}}/graphql', message);
  send({ type: 'connecting', timestamp: 1 });
  send({ type: 'connected', protocol: 'graphql-ws', timestamp: 2 });
  send({ type: 'data', payload: { data: { tick: 1 } }, timestamp: 3 });
  send({ type: 'error', error: 'boom', timestamp: 4 });
  send({ type: 'complete', timestamp: 5 });
  send({ type: 'cancelled', timestamp: 6 });

  const { frames } = useConsoleStore.getState();
  expect(frames.map((f) => f.direction)).toEqual(['system', 'in', 'system', 'system', 'system']);
  expect(frames[0]?.payload).toBe('Connected to {{base}}/graphql (graphql-ws)');
  expect(frames.every((f) => f.label === 'Ticks' && f.connectionId === 'g1')).toBe(true);
  expect(events().find((e) => e.payload === 'boom')?.kind).toBe('error');
});
