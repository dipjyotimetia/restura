import * as dns from 'node:dns';
import type * as http from 'node:http';
import * as net from 'node:net';
import {
  assertResolvedAddressAllowed,
  isPrivateAddress,
  loopbackName,
} from '@shared/protocol/url-validation';
import { requireSecretValueMain } from './required-secret';

/**
 * Resolve a target once and reject DNS rebinding to prohibited addresses before
 * Undici connects. Cloud metadata remains blocked by the shared URL guard.
 */
export function createSecureLookup(
  hostname: string,
  allowLocalhost: boolean,
  allowPrivateIPs: boolean
): NonNullable<http.RequestOptions['lookup']> {
  const allowPrivate = allowPrivateIPs || (net.isIP(hostname) !== 0 && isPrivateAddress(hostname));
  return (lookupHostname, options, callback) => {
    dns.lookup(loopbackName(lookupHostname), options, (error, address, family) => {
      if (error) {
        callback(error, address as never, family as never);
        return;
      }
      const addresses = Array.isArray(address) ? address : [{ address, family }];
      try {
        for (const entry of addresses) {
          assertResolvedAddressAllowed(hostname, entry.address, {
            allowLocalhost,
            allowPrivateLiteralHost: allowPrivate,
            loopbackNeedsLocalhost: true,
          });
        }
        callback(null, address as never, family as never);
      } catch (error) {
        callback(error as Error, address as never, family as never);
      }
    });
  };
}

/** SOCKS carries host names, user names and passwords behind a one-byte length. */
const SOCKS_MAX_FIELD_BYTES = 255;

/** A SOCKS target: the URL host without IPv6 brackets, classified for the wire. */
type SocksTarget =
  | { kind: 'ipv4'; bytes: Buffer }
  | { kind: 'ipv6'; bytes: Buffer }
  | { kind: 'domain'; name: string };

function ipv4ToBytes(address: string): Buffer {
  return Buffer.from(address.split('.').map((octet) => Number.parseInt(octet, 10)));
}

/**
 * The 16 network-order bytes of an IPv6 literal (already validated by
 * `net.isIP`): expands `::` and a trailing dotted IPv4 (`::ffff:192.0.2.1`).
 */
export function ipv6ToBytes(address: string): Buffer {
  let text = address;
  const lastColon = text.lastIndexOf(':');
  const tail = text.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = ipv4ToBytes(tail);
    const hi = ((v4[0] ?? 0) << 8) | (v4[1] ?? 0);
    const lo = ((v4[2] ?? 0) << 8) | (v4[3] ?? 0);
    text = `${text.slice(0, lastColon + 1)}${hi.toString(16)}:${lo.toString(16)}`;
  }
  const words = (part: string): number[] =>
    part === '' ? [] : part.split(':').map((group) => Number.parseInt(group, 16));
  const [head = '', rest] = text.split('::');
  const before = words(head);
  const after = rest === undefined ? [] : words(rest);
  const zeros = rest === undefined ? 0 : 8 - before.length - after.length;
  const all = [...before, ...new Array<number>(zeros).fill(0), ...after];
  if (
    all.length !== 8 ||
    all.some((word) => !Number.isInteger(word) || word < 0 || word > 0xffff)
  ) {
    throw new Error(`Invalid IPv6 address: ${address}`);
  }
  const bytes = Buffer.alloc(16);
  all.forEach((word, i) => bytes.writeUInt16BE(word, i * 2));
  return bytes;
}

function unbracket(host: string): string {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
}

/**
 * Classify a URL host for a SOCKS request. `URL.hostname` keeps IPv6 brackets
 * (`[::1]`), which are URL syntax, not part of the address.
 */
export function socksTarget(host: string): SocksTarget {
  const bare = unbracket(host);
  const family = net.isIP(bare);
  if (family === 4) return { kind: 'ipv4', bytes: ipv4ToBytes(bare) };
  if (family === 6) return { kind: 'ipv6', bytes: ipv6ToBytes(bare) };
  return { kind: 'domain', name: bare };
}

function socksPort(port: number): Buffer {
  if (!Number.isInteger(port) || port < 0 || port > 0xffff) {
    throw new Error(`SOCKS target port ${port} is out of range`);
  }
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16BE(port, 0);
  return bytes;
}

function lengthPrefixed(value: string, what: string, proxyType: string): Buffer {
  const bytes = Buffer.from(value, 'utf8');
  if (bytes.length > SOCKS_MAX_FIELD_BYTES) {
    throw new Error(
      `${proxyType} ${what} is ${bytes.length} bytes; the protocol allows at most ${SOCKS_MAX_FIELD_BYTES}`
    );
  }
  return Buffer.concat([Buffer.from([bytes.length]), bytes]);
}

/**
 * SOCKS4 CONNECT: an IPv4 literal goes as DSTIP; a host name uses the SOCKS4a
 * extension (DSTIP 0.0.0.1 + NUL-terminated name). IPv6 has no SOCKS4 form.
 */
export function buildSocks4ConnectRequest(host: string, port: number, userId = ''): Buffer {
  const target = socksTarget(host);
  if (target.kind === 'ipv6') {
    throw new Error(
      'SOCKS4 proxies cannot reach an IPv6 address; use a SOCKS5 proxy for this target'
    );
  }
  if (userId.includes('\0')) throw new Error('SOCKS4 user id must not contain a NUL byte');
  const head = Buffer.concat([Buffer.from([0x04, 0x01]), socksPort(port)]);
  const user = Buffer.from(`${userId}\0`, 'utf8');
  if (target.kind === 'ipv4') return Buffer.concat([head, target.bytes, user]);
  if (target.name.length === 0 || target.name.includes('\0')) {
    throw new Error('SOCKS4a target host name is empty or contains a NUL byte');
  }
  return Buffer.concat([
    head,
    Buffer.from([0x00, 0x00, 0x00, 0x01]),
    user,
    Buffer.from(`${target.name}\0`, 'utf8'),
  ]);
}

/** SOCKS5 CONNECT with ATYP 0x01 (IPv4), 0x04 (IPv6) or 0x03 (domain name). */
export function buildSocks5ConnectRequest(host: string, port: number): Buffer {
  const target = socksTarget(host);
  const portBytes = socksPort(port);
  if (target.kind === 'ipv4') {
    return Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x01]), target.bytes, portBytes]);
  }
  if (target.kind === 'ipv6') {
    return Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x04]), target.bytes, portBytes]);
  }
  if (target.name.length === 0) throw new Error('SOCKS5 target host name is empty');
  return Buffer.concat([
    Buffer.from([0x05, 0x01, 0x00, 0x03]),
    lengthPrefixed(target.name, 'target host name', 'SOCKS5'),
    portBytes,
  ]);
}

/** RFC 1929 username/password sub-negotiation request. */
export function buildSocks5AuthRequest(username: string, password: string): Buffer {
  return Buffer.concat([
    Buffer.from([0x01]),
    lengthPrefixed(username, 'username', 'SOCKS5 proxy'),
    lengthPrefixed(password, 'password', 'SOCKS5 proxy'),
  ]);
}

/** The proxy fields a SOCKS dial needs (`type` other than `socks4` means SOCKS5). */
export interface SocksProxyEndpoint {
  enabled?: boolean;
  type: string;
  host: string;
  port: number;
  auth?: { username: string; password: unknown };
}

/** Longest wait for the proxy to accept the connection and answer the handshake. */
const SOCKS_HANDSHAKE_TIMEOUT_MS = 30_000;

/**
 * Reads exactly the bytes asked for, however TCP split them. A SOCKS reply may
 * arrive in several segments, or in one segment with the first bytes the target
 * sent; taking "one data event" as "one reply" leaks reply bytes into the
 * tunnel (a broken TLS handshake) or drops the target's (a server that speaks
 * first). Bytes past the last reply go back on the socket.
 */
class HandshakeReader {
  #buffered = Buffer.alloc(0);
  #wanted: { size: number; resolve: (bytes: Buffer) => void } | undefined;
  readonly #socket: net.Socket;
  readonly #onReadable = (): void => {
    for (let chunk = this.#socket.read(); chunk !== null; chunk = this.#socket.read()) {
      this.#buffered = Buffer.concat([this.#buffered, chunk as Buffer]);
    }
    this.#deliver();
  };

  constructor(socket: net.Socket) {
    this.#socket = socket;
    socket.on('readable', this.#onReadable);
  }

  read(size: number): Promise<Buffer> {
    return new Promise((resolve) => {
      this.#wanted = { size, resolve };
      this.#deliver();
    });
  }

  release(): void {
    // Back to a stream nobody reads yet: bytes wait for the tunnel's owner.
    this.#socket.off('readable', this.#onReadable);
    if (this.#buffered.length > 0) this.#socket.unshift(this.#buffered);
  }

  #deliver(): void {
    const wanted = this.#wanted;
    if (!wanted || this.#buffered.length < wanted.size) return;
    this.#wanted = undefined;
    const bytes = this.#buffered.subarray(0, wanted.size);
    this.#buffered = this.#buffered.subarray(wanted.size);
    wanted.resolve(bytes);
  }
}

async function socks4Handshake(
  socket: net.Socket,
  reader: HandshakeReader,
  connectRequest: Buffer
): Promise<void> {
  socket.write(connectRequest);
  const reply = await reader.read(8);
  if (reply[1] !== 0x5a) {
    throw new Error(`SOCKS4 proxy rejected connection (code ${reply[1]})`);
  }
}

async function socks5Handshake(
  socket: net.Socket,
  reader: HandshakeReader,
  proxy: SocksProxyEndpoint,
  connectRequest: Buffer
): Promise<void> {
  // A configured password whose keychain handle is gone fails the connection:
  // never authenticate to the proxy without it.
  const password = requireSecretValueMain(proxy.auth?.password, 'Proxy password');
  const username = proxy.auth?.username;
  socket.write(username ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]));
  const greeting = await reader.read(2);
  if (greeting[0] !== 0x05) throw new Error('SOCKS5 invalid server greeting');
  if (greeting[1] === 0x02 && username) {
    socket.write(buildSocks5AuthRequest(username, password ?? ''));
    const reply = await reader.read(2);
    if (reply[1] !== 0x00) throw new Error('SOCKS5 authentication failed');
  } else if (greeting[1] !== 0x00) {
    throw new Error('SOCKS5 no acceptable auth method');
  }

  socket.write(connectRequest);
  const head = await reader.read(4);
  if (head[0] !== 0x05) throw new Error('SOCKS5 invalid connection reply');
  if (head[1] !== 0x00) throw new Error(`SOCKS5 connection failed (code ${head[1]})`);
  // The bound address is unused, but it must be read off the socket whole.
  const addressBytes =
    head[3] === 0x01 ? 4 : head[3] === 0x04 ? 16 : ((await reader.read(1))[0] ?? 0);
  await reader.read(addressBytes + 2);
}

/** Open a raw TCP tunnel through a SOCKS4 or SOCKS5 proxy. */
export function openSocksSocket(
  proxy: SocksProxyEndpoint,
  targetHost: string,
  targetPort: number,
  signal?: AbortSignal
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    // Build the CONNECT request before dialling: a target the protocol cannot
    // carry (IPv6 over SOCKS4, an over-long name) fails without a connection.
    const connectRequest =
      proxy.type === 'socks4'
        ? buildSocks4ConnectRequest(targetHost, targetPort, proxy.auth?.username ?? '')
        : buildSocks5ConnectRequest(targetHost, targetPort);
    if (proxy.type !== 'socks4' && proxy.auth?.username) {
      lengthPrefixed(proxy.auth.username, 'username', 'SOCKS5 proxy');
    }
    const socket = net.createConnection({
      host: unbracket(proxy.host),
      port: proxy.port,
      // The proxy host is user-configured (Settings): private/loopback is legitimate
      // (matches the HTTP ProxyAgent path); cloud metadata stays blocked.
      lookup: createSecureLookup(proxy.host, true, true),
    });
    let settled = false;
    const settle = (finish: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.off('connect', onConnect);
      socket.off('error', fail);
      socket.off('close', onClose);
      signal?.removeEventListener('abort', onAbort);
      finish();
    };
    const fail = (cause: Error): void =>
      settle(() => {
        socket.destroy();
        reject(cause);
      });
    const onClose = (): void =>
      fail(new Error('SOCKS proxy closed the connection during the handshake'));
    const onAbort = (): void => {
      const error = new Error('Operation cancelled.');
      error.name = 'AbortError';
      fail(error);
    };
    const timer = setTimeout(
      () => fail(new Error(`SOCKS proxy did not answer within ${SOCKS_HANDSHAKE_TIMEOUT_MS}ms`)),
      SOCKS_HANDSHAKE_TIMEOUT_MS
    );
    socket.once('error', fail);
    socket.once('close', onClose);
    signal?.addEventListener('abort', onAbort, { once: true });
    const onConnect = (): void => {
      const reader = new HandshakeReader(socket);
      const handshake =
        proxy.type === 'socks4'
          ? socks4Handshake(socket, reader, connectRequest)
          : socks5Handshake(socket, reader, proxy, connectRequest);
      handshake.then(
        () =>
          settle(() => {
            reader.release();
            resolve(socket);
          }),
        fail
      );
    };
    socket.once('connect', onConnect);
  });
}
