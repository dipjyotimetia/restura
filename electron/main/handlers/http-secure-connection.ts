import * as dns from 'node:dns';
import type * as http from 'node:http';
import * as net from 'node:net';
import { assertResolvedAddressAllowed, isPrivateAddress } from '@shared/protocol/url-validation';
import { requireSecretValueMain } from '../security/required-secret';
import type { ElectronProxyConfig } from './http-handler';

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
    dns.lookup(lookupHostname, options, (error, address, family) => {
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

/**
 * Classify a URL host for a SOCKS request. `URL.hostname` keeps IPv6 brackets
 * (`[::1]`), which are URL syntax, not part of the address.
 */
export function socksTarget(host: string): SocksTarget {
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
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

/** Open a raw TCP tunnel through a SOCKS4 or SOCKS5 proxy. */
export function openSocksSocket(
  proxy: ElectronProxyConfig,
  targetHost: string,
  targetPort: number,
  signal?: AbortSignal
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    // Build the CONNECT request before dialling: a target the protocol cannot
    // carry (IPv6 over SOCKS4, an over-long name) fails without a connection.
    let connectRequest: Buffer;
    try {
      connectRequest =
        proxy.type === 'socks4'
          ? buildSocks4ConnectRequest(targetHost, targetPort, proxy.auth?.username ?? '')
          : buildSocks5ConnectRequest(targetHost, targetPort);
      if (proxy.type !== 'socks4' && proxy.auth?.username) {
        lengthPrefixed(proxy.auth.username, 'username', 'SOCKS5 proxy');
      }
    } catch (cause) {
      reject(cause);
      return;
    }
    const socket = net.createConnection({
      host: proxy.host,
      port: proxy.port,
      // The proxy host is user-configured (Settings): private/loopback is legitimate
      // (matches the HTTP ProxyAgent path); cloud metadata stays blocked.
      lookup: createSecureLookup(proxy.host, true, true),
    });
    let settled = false;
    let dataListener: ((data: Buffer) => void) | undefined;
    const cleanup = () => {
      socket.removeListener('error', onError);
      socket.removeListener('connect', onConnect);
      if (dataListener) socket.removeListener('data', dataListener);
      signal?.removeEventListener('abort', onAbort);
    };
    const fail = (cause: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.destroy();
      reject(cause);
    };
    const succeed = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(socket);
    };
    const onError = (cause: Error) => fail(cause);
    const onAbort = () => {
      const error = new Error('Operation cancelled.');
      error.name = 'AbortError';
      fail(error);
    };
    const onConnect = () => {
      if (proxy.type === 'socks4') {
        socket.write(connectRequest);
        dataListener = (reply: Buffer) => {
          if (reply[1] === 0x5a) succeed();
          else fail(new Error(`SOCKS4 proxy rejected connection (code ${reply[1]})`));
        };
        socket.once('data', dataListener);
        return;
      }

      const hasAuth = !!proxy.auth?.username;
      socket.write(
        hasAuth ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00])
      );
      dataListener = (greeting: Buffer) => {
        if (greeting[0] !== 0x05) {
          fail(new Error('SOCKS5 invalid server greeting'));
          return;
        }
        const sendConnect = () => {
          socket.write(connectRequest);
          dataListener = (reply: Buffer) => {
            if (reply[1] !== 0x00) fail(new Error(`SOCKS5 connection failed (code ${reply[1]})`));
            else succeed();
          };
          socket.once('data', dataListener);
        };
        let password: string | undefined;
        try {
          // A configured password whose keychain handle is gone fails the
          // connection — never authenticate to the proxy without it.
          password = requireSecretValueMain(proxy.auth?.password, 'Proxy password');
        } catch (cause) {
          fail(cause as Error);
          return;
        }
        if (greeting[1] === 0x00) {
          sendConnect();
        } else if (greeting[1] === 0x02 && proxy.auth?.username && password) {
          let authRequest: Buffer;
          try {
            authRequest = buildSocks5AuthRequest(proxy.auth.username, password);
          } catch (cause) {
            fail(cause as Error);
            return;
          }
          socket.write(authRequest);
          dataListener = (reply: Buffer) => {
            if (reply[1] !== 0x00) {
              fail(new Error('SOCKS5 authentication failed'));
              return;
            }
            sendConnect();
          };
          socket.once('data', dataListener);
        } else {
          fail(new Error('SOCKS5 no acceptable auth method'));
        }
      };
      socket.once('data', dataListener);
    };
    socket.once('error', onError);
    socket.once('connect', onConnect);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
