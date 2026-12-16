// @vitest-environment node
import * as net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildSocks4ConnectRequest,
  buildSocks5AuthRequest,
  buildSocks5ConnectRequest,
  ipv6ToBytes,
  openSocksSocket,
} from '../handlers/http-secure-connection';

const hex = (bytes: Buffer) => bytes.toString('hex');

describe('ipv6ToBytes', () => {
  it.each([
    ['::1', '00000000000000000000000000000001'],
    ['::', '00000000000000000000000000000000'],
    ['2001:db8::8a2e:370:7334', '20010db80000000000008a2e03707334'],
    ['fe80::', 'fe800000000000000000000000000000'],
    ['1:2:3:4:5:6:7:8', '00010002000300040005000600070008'],
    ['::ffff:192.0.2.1', '00000000000000000000ffffc0000201'],
    ['64:ff9b::10.0.0.1', '0064ff9b00000000000000000a000001'],
    ['::1.2.3.4', '00000000000000000000000001020304'],
  ])('%s', (address, expected) => {
    expect(hex(ipv6ToBytes(address))).toBe(expected);
  });
});

describe('buildSocks5ConnectRequest', () => {
  it('sends an IPv6 literal as ATYP 0x04 with 16 address bytes, brackets stripped', () => {
    const req = buildSocks5ConnectRequest('[2001:db8::1]', 443);
    expect(hex(req)).toBe(`05010004${'20010db8000000000000000000000001'}01bb`);
    expect(req.length).toBe(4 + 16 + 2);
  });

  it('sends an IPv4 literal as ATYP 0x01 with 4 address bytes', () => {
    expect(hex(buildSocks5ConnectRequest('192.0.2.10', 80))).toBe('05010001c000020a0050');
  });

  it('sends a host name as ATYP 0x03 with a length byte', () => {
    const req = buildSocks5ConnectRequest('example.com', 8080);
    expect(hex(req)).toBe(`050100030b${Buffer.from('example.com').toString('hex')}1f90`);
  });

  it('refuses a host name over 255 bytes instead of overflowing the length byte', () => {
    const long = `${`${'a'.repeat(63)}.`.repeat(4)}com`; // 259 bytes
    expect(() => buildSocks5ConnectRequest(long, 443)).toThrow(/at most 255/);
  });
});

describe('buildSocks5AuthRequest', () => {
  it('encodes RFC 1929 username/password', () => {
    expect(hex(buildSocks5AuthRequest('u', 'pw'))).toBe('010175027077');
  });

  it('refuses a username or password over 255 bytes', () => {
    expect(() => buildSocks5AuthRequest('u'.repeat(256), 'pw')).toThrow(/username.*at most 255/);
    expect(() => buildSocks5AuthRequest('u', 'p'.repeat(256))).toThrow(/password.*at most 255/);
  });
});

describe('buildSocks4ConnectRequest', () => {
  it('sends an IPv4 literal as plain SOCKS4 DSTIP (no 4a host name)', () => {
    expect(hex(buildSocks4ConnectRequest('10.1.2.3', 443, 'bob'))).toBe('040101bb0a010203626f6200');
  });

  it('uses SOCKS4a for a host name', () => {
    // VER CMD PORT, DSTIP 0.0.0.1, empty user id + NUL, host name + NUL.
    expect(hex(buildSocks4ConnectRequest('example.com', 80))).toBe(
      `040100500000000100${Buffer.from('example.com').toString('hex')}00`
    );
  });

  it('refuses an IPv6 target with a clear error', () => {
    expect(() => buildSocks4ConnectRequest('[::1]', 443)).toThrow(/SOCKS4.*IPv6.*SOCKS5/);
  });
});

describe('openSocksSocket target encoding on the wire', () => {
  let server: net.Server | undefined;
  afterEach(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = undefined;
  });

  /** A minimal SOCKS5 server that records the CONNECT request and succeeds. */
  async function socks5Server(): Promise<{ port: number; connect: Promise<Buffer> }> {
    let deliver: (b: Buffer) => void = () => {};
    const connect = new Promise<Buffer>((resolve) => {
      deliver = resolve;
    });
    server = net.createServer((sock) => {
      let stage = 0;
      sock.on('data', (chunk) => {
        if (stage === 0) {
          stage = 1;
          sock.write(Buffer.from([0x05, 0x00]));
          return;
        }
        deliver(Buffer.from(chunk));
        sock.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
      });
    });
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    const address = server.address() as net.AddressInfo;
    return { port: address.port, connect };
  }

  it('sends a bracketed IPv6 URL host as ATYP 0x04, not as a domain', async () => {
    const { port, connect } = await socks5Server();
    const socket = await openSocksSocket(
      { enabled: true, type: 'socks5', host: '127.0.0.1', port },
      '[::1]',
      8443
    );
    socket.destroy();
    expect(hex(await connect)).toBe(`05010004${'0'.repeat(30)}0120fb`);
  });

  it('rejects an IPv6 target on a SOCKS4 proxy before connecting', async () => {
    await expect(
      openSocksSocket({ enabled: true, type: 'socks4', host: '127.0.0.1', port: 1 }, '[::1]', 80)
    ).rejects.toThrow(/SOCKS4.*IPv6/);
  });

  it('rejects an over-long SOCKS5 username before connecting', async () => {
    await expect(
      openSocksSocket(
        {
          enabled: true,
          type: 'socks5',
          host: '127.0.0.1',
          port: 1,
          auth: { username: 'u'.repeat(300), password: 'pw' },
        },
        'example.com',
        80
      )
    ).rejects.toThrow(/username.*at most 255/);
  });
});
