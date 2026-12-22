import * as http from 'node:http';
import * as https from 'node:https';
import type * as net from 'node:net';
import { tunnelTarget } from '../../security/policy-transport';
import { createProxiedAgent, type ProxyEndpoint } from '../../security/proxy-tunnel';

/** Largest registry response read into the main process. */
export const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

/**
 * Bound every response read through the agent — including the library's
 * mappersmith path, which buffers bodies without a limit — so a hostile
 * registry cannot exhaust main-process memory. Counters reset when a
 * keep-alive socket returns to the pool.
 */
export function capResponseBytes<A extends http.Agent>(agent: A, maxBytes = MAX_RESPONSE_BYTES): A {
  const received = new WeakMap<object, number>();
  // Node's contract: return the socket, or answer later through the callback
  // (a proxied agent, which first opens its tunnel).
  type OnSocket = (error: Error | null, socket?: net.Socket) => void;
  const target = agent as unknown as {
    createConnection: (options: unknown, callback?: OnSocket) => net.Socket | undefined;
  };
  const create = target.createConnection.bind(agent);
  const cap = (socket: net.Socket): net.Socket => {
    socket.on('data', (chunk: Buffer) => {
      const total = (received.get(socket) ?? 0) + chunk.length;
      received.set(socket, total);
      if (total > maxBytes) {
        socket.destroy(new Error('Schema Registry response exceeded the size limit.'));
      }
    });
    return socket;
  };
  target.createConnection = (options, callback) => {
    const socket = create(options, (error, opened) => callback?.(error, opened && cap(opened)));
    return socket && cap(socket);
  };
  agent.on('free', (socket: object) => received.set(socket, 0));
  return agent;
}

/** The agent every registry request uses: tunnelled when the Settings proxy applies, and size-capped. */
export function createRegistryAgent(
  url: URL,
  options: https.AgentOptions,
  proxy: ProxyEndpoint | undefined
): http.Agent {
  if (proxy) {
    return capResponseBytes(createProxiedAgent(proxy, tunnelTarget(url.href), options));
  }
  return capResponseBytes(
    url.protocol === 'https:' ? new https.Agent(options) : new http.Agent(options)
  );
}
