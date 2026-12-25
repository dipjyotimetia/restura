import { beforeEach, describe, expect, it } from 'vitest';
import { kafkaDraftOf, kafkaPresetFromConnection } from '@/features/kafka/lib/kafkaPreset';
import { useKafkaStore } from '@/features/kafka/store/useKafkaStore';
import { mqttDraftOf, mqttPresetFromConnection } from '@/features/mqtt/lib/mqttPreset';
import { useMqttStore } from '@/features/mqtt/store/useMqttStore';
import {
  socketIoDraftOf,
  socketIoPresetFromConnection,
} from '@/features/socketio/lib/socketioPreset';
import { useSocketIOStore } from '@/features/socketio/store/useSocketIOStore';
import {
  webSocketDraftOf,
  webSocketPresetFromConnection,
} from '@/features/websocket/lib/websocketPreset';
import { useWebSocketStore } from '@/features/websocket/store/useWebSocketStore';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { CollectionItem } from '@/types';
import {
  clearComposerDrafts,
  setKafkaProduceDraft,
  setMqttComposerDraft,
  setSocketIoComposerDraft,
  setWebSocketComposerDraft,
} from '../composerDrafts';

interface Row {
  connections: Record<string, Record<string, unknown>>;
}
interface PersistedStore {
  getState: () => {
    connections: Record<string, { id: string }>;
    ensureConnectionForTab: (tabId: string) => string;
  };
  subscribe: (listener: () => void) => () => void;
  persist: {
    getOptions: () => {
      partialize?: (state: never) => unknown;
      merge?: (row: unknown, state: never) => unknown;
    };
  };
}

const kafka = {
  key: 'k',
  keyEncoding: 'utf8' as const,
  value: '{"id":"{{id}}"}',
  valueEncoding: 'json' as const,
  headers: [{ id: 'h', key: 'x', value: '1', enabled: true }],
  partition: '2',
};
const mqtt = {
  pubTopic: 'a/b',
  pubPayload: 'on',
  pubQos: 1 as const,
  pubRetain: true,
  subTopic: 'a/#',
  subQos: 2 as const,
};
const websocket = { body: 'hello', format: 'text' as const };
const socketio = { eventName: 'order', args: '[1]', ack: true };

const cases = [
  {
    name: 'kafka',
    store: useKafkaStore as unknown as PersistedStore,
    draft: kafka,
    save: (id: string) => setKafkaProduceDraft(id, kafka),
    read: kafkaDraftOf,
    preset: (conn: unknown) => kafkaPresetFromConnection(conn as never, 'Saved', 'item'),
  },
  {
    name: 'mqtt',
    store: useMqttStore as unknown as PersistedStore,
    draft: mqtt,
    save: (id: string) => setMqttComposerDraft(id, mqtt),
    read: mqttDraftOf,
    preset: (conn: unknown) => mqttPresetFromConnection(conn as never, 'Saved', 'item'),
  },
  {
    name: 'websocket',
    store: useWebSocketStore as unknown as PersistedStore,
    draft: websocket,
    save: (id: string) => setWebSocketComposerDraft(id, websocket),
    read: webSocketDraftOf,
    preset: (conn: unknown) => webSocketPresetFromConnection(conn as never, 'Saved', 'item'),
  },
  {
    name: 'socketio',
    store: useSocketIOStore as unknown as PersistedStore,
    draft: socketio,
    save: (id: string) => setSocketIoComposerDraft(id, socketio),
    read: socketIoDraftOf,
    preset: (conn: unknown) => socketIoPresetFromConnection(conn as never, 'Saved', 'item'),
  },
];

describe.each(cases)('$name message across a restart', ({ store, draft, save, read, preset }) => {
  let id: string;
  const row = () => store.persist.getOptions().partialize?.(store.getState() as never) as Row;
  const load = (saved: unknown) =>
    store.persist.getOptions().merge?.(saved, store.getState() as never) as Row;

  beforeEach(() => {
    useCollectionStore.setState({ collections: [] });
    useRequestStore.setState({
      tabs: [
        { id: 'tab', request: { type: 'http' }, savedRequestId: 'item', isDirty: false },
      ] as never,
    });
    id = store.getState().ensureConnectionForTab('tab');
    clearComposerDrafts(id);
  });

  it('is written with its connection and handed back on load', () => {
    expect(row().connections[id]).not.toHaveProperty('composer');
    let writes = 0;
    const stop = store.subscribe(() => writes++);
    save(id);
    save(id);
    stop();
    expect(writes, 'one write for one change').toBe(1);

    const saved = row();
    clearComposerDrafts(id); // the next launch starts without drafts in memory
    const loaded = load(saved);
    expect(read(id)).toEqual(draft);
    expect(loaded.connections[id]).not.toHaveProperty('composer');
  });

  it('drops a damaged draft but keeps the connection', () => {
    const saved = row();
    saved.connections[id] = { ...saved.connections[id], composer: { key: 1 } };
    expect(load(saved).connections[id]).toMatchObject({ id });
    expect(read(id)).toBeUndefined();
    expect(load({ connections: { odd: null } }).connections).toEqual({ odd: null });
    expect(load(undefined).connections[id]).toMatchObject({ id });
  });

  it("falls back to the saved item's message, so a Save keeps it", () => {
    save(id);
    const conn = store.getState().connections[id];
    const item = preset(conn);
    clearComposerDrafts(id);
    const linkTo = (request: CollectionItem['request']) =>
      useCollectionStore.setState({
        collections: [
          {
            id: 'c',
            name: 'C',
            items: [
              {
                id: 'f',
                name: 'F',
                type: 'folder',
                items: [{ id: 'item', name: 'Saved', type: 'request', request }],
              },
            ],
          },
        ] as never,
      });
    linkTo(item);
    expect(read(id)).toEqual(draft);
    expect(preset(conn)).toEqual(item);

    linkTo({ ...item, type: 'http' } as never);
    expect(read(id)).toBeUndefined();
    expect(read(null)).toBeUndefined();
    expect(read('another-connection')).toBeUndefined();
  });
});

describe('MQTT subscriptions across a restart', () => {
  it('keeps what was asked for, without the state of the last session', () => {
    const id = useMqttStore.getState().ensureConnectionForTab('tab-subs');
    const asked = {
      topicFilter: 'a/#',
      requestedQos: 1 as const,
      options: { noLocal: true },
      subscriptionIdentifier: 7,
    };
    useMqttStore
      .getState()
      .upsertSubscription(id, { ...asked, status: 'subscribed', grantedQos: 1 });
    const options = useMqttStore.persist.getOptions();
    const row = options.partialize?.(useMqttStore.getState()) as Row;
    expect(row.connections[id]?.subscriptions).toEqual([{ ...asked, status: 'subscribing' }]);

    const state = useMqttStore.getState();
    const conn = state.connections[id];
    const load = (subscriptions: unknown) => {
      const loaded = { ...state, connections: { [id]: { ...conn, subscriptions } } } as never;
      options.onRehydrateStorage?.(state)?.(loaded, undefined);
      return (loaded as Row).connections[id]?.subscriptions;
    };
    expect(load([asked, { topicFilter: 'b', requestedQos: 0 }, { topicFilter: '' }])).toEqual([
      { ...asked, status: 'subscribing' },
      { topicFilter: 'b', requestedQos: 0, status: 'subscribing' },
    ]);
    expect(load('damaged')).toEqual([]);
  });
});
