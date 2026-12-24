import { describe, expect, it } from 'vitest';
import { socketIoConnectErrorMessage } from './socketio-connect-error';

const failure = (message: string, extra: object) => Object.assign(new Error(message), extra);

describe('socketIoConnectErrorMessage', () => {
  it('adds the reason engine.io keeps beside its own message', () => {
    expect(
      socketIoConnectErrorMessage(
        failure('websocket error', {
          description: { message: 'connect ECONNREFUSED 127.0.0.1:1' },
        })
      )
    ).toBe('websocket error: connect ECONNREFUSED 127.0.0.1:1');
    expect(
      socketIoConnectErrorMessage(
        failure('xhr poll error', {
          description: 0,
          context: { responseText: 'Error: getaddrinfo ENOTFOUND nope.invalid\n    at x' },
        })
      )
    ).toBe('xhr poll error: getaddrinfo ENOTFOUND nope.invalid');
    expect(
      socketIoConnectErrorMessage(
        failure('xhr poll error', { description: 404, context: { responseText: 'nope' } })
      )
    ).toBe('xhr poll error: HTTP 404');
  });

  it('says plainly that a redirect is not followed', () => {
    const message =
      "Server redirected the Socket.IO handshake (HTTP 302); redirects aren't followed";
    const description = { message: 'Unexpected server response: 302' };
    expect(socketIoConnectErrorMessage(failure('websocket error', { description }))).toBe(message);
    expect(socketIoConnectErrorMessage(failure('xhr poll error', { description: 302 }))).toBe(
      message
    );
  });

  it('leaves a middleware refusal and a bare failure alone', () => {
    expect(socketIoConnectErrorMessage(new Error('unauthorized'))).toBe('unauthorized');
    expect(socketIoConnectErrorMessage(failure('xhr poll error', { description: 0 }))).toBe(
      'xhr poll error'
    );
  });
});
