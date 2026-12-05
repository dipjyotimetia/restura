import { beforeEach, describe, expect, it } from 'vitest';
import { useSocketIOStore } from '@/features/socketio/store/useSocketIOStore';
import { socketioCodegenOptions } from '../SocketIOCodeDialog';

function connectionWith(authJson: string) {
  const store = useSocketIOStore.getState();
  const id = store.createConnection('https://io.example.com');
  store.updateConnectionField(id, 'authMode', 'json');
  store.updateConnectionField(id, 'authJson', authJson);
  const connection = useSocketIOStore.getState().connections[id];
  if (!connection) throw new Error('connection not created');
  return connection;
}

describe('socketioCodegenOptions', () => {
  beforeEach(() => useSocketIOStore.setState({ connections: {} }));

  it('keeps JSON auth keys whose values are unquoted {{variables}}', () => {
    const options = socketioCodegenOptions(connectionWith('{"token": {{token}}, "n": "{{n}}"}'), {
      eventName: '',
      args: '',
    });
    expect(options.authKeys).toEqual(['token', 'n']);
  });
});
