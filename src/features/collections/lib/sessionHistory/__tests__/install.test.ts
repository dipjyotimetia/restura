import { describe, expect, it, vi } from 'vitest';

const started = vi.hoisted(() => [] as string[]);
vi.mock('../websocketSessions', () => ({
  trackWebSocketSessions: () => started.push('websocket'),
}));
vi.mock('../kafkaSessions', () => ({ trackKafkaSessions: () => started.push('kafka') }));
vi.mock('../mqttSessions', () => ({ trackMqttSessions: () => started.push('mqtt') }));
vi.mock('../socketioSessions', () => ({ trackSocketIoSessions: () => started.push('socketio') }));

import { bindConnectionManager } from '@/lib/shared/connection-lifecycle';
import { installSessionHistory } from '../install';

describe('installSessionHistory (#904)', () => {
  it('starts a protocol recorder once, when its connection manager loads', async () => {
    bindConnectionManager('websocket', {});
    installSessionHistory();
    installSessionHistory(); // idempotent
    await vi.waitFor(() => expect(started).toEqual(['websocket']));

    bindConnectionManager('kafka', {});
    bindConnectionManager('kafka', {}); // a re-bind is not a new protocol
    bindConnectionManager('sse', {}); // SSE records its own entries
    await vi.waitFor(() => expect(started).toEqual(['websocket', 'kafka']));
  });
});
