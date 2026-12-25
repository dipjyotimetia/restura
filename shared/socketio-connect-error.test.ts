import { describe, expect, it } from 'vitest';
import { socketIoConnectErrorMessage, socketIoRefusalData } from './socketio-connect-error';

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

describe('socketIoRefusalData', () => {
  it('hands on what the middleware attached, log-safe, and nothing otherwise', () => {
    expect(
      socketIoRefusalData(failure('no', { data: { code: 'E1', raw: new Uint8Array([1]) } }))
    ).toEqual({ code: 'E1', raw: { $binary: 'AQ==' } });
    expect(socketIoRefusalData(new Error('no'))).toBeUndefined();
    expect(socketIoRefusalData(failure('no', { data: null }))).toBeUndefined();
  });
});
