import { describe, expect, it } from 'vitest';
import { parseBrokerLogins, parseBrokerTls, parsePairs } from '../brokerAuthFlags';

describe('--broker-auth', () => {
  it('parses every login form', () => {
    expect(
      parseBrokerLogins([
        'a=plain:svc:PASS_A',
        'b=scram-sha-256:svc:orders:PASS_B',
        'c=SCRAM-SHA-512:svc:PASS_C',
        'd=basic:device-1:PASS_D',
        'e=oauthbearer:KAFKA_TOKEN',
        'f=aws-msk-iam:eu-west-1',
        'g=aws-msk-iam:us-east-1:analytics',
      ])
    ).toEqual({
      a: { mechanism: 'PLAIN', username: 'svc', passwordEnv: 'PASS_A' },
      b: { mechanism: 'SCRAM-SHA-256', username: 'svc:orders', passwordEnv: 'PASS_B' },
      c: { mechanism: 'SCRAM-SHA-512', username: 'svc', passwordEnv: 'PASS_C' },
      d: { username: 'device-1', passwordEnv: 'PASS_D' },
      e: { mechanism: 'OAUTHBEARER', passwordEnv: 'KAFKA_TOKEN' },
      f: { mechanism: 'AWS_MSK_IAM', region: 'eu-west-1' },
      g: { mechanism: 'AWS_MSK_IAM', region: 'us-east-1', profile: 'analytics' },
    });
  });

  it.each([
    ['a=gssapi:u:ENV', /unknown mechanism/],
    ['a=plain:u:hunter2!', /<user>:<ENV_VAR>/],
    ['a=plain:ENV', /<user>:<ENV_VAR>/],
    ['a=basic::ENV', /<user>:<ENV_VAR>/],
    ['a=oauthbearer:', /one environment variable/],
    ['a=oauthbearer:not-a-var!', /one environment variable/],
    ['a=oauthbearer:A:B', /one environment variable/],
    ['a=aws-msk-iam', /region and an optional AWS profile/],
    ['a=aws-msk-iam:eu-west-1:', /region and an optional AWS profile/],
    ['a=aws-msk-iam:eu-west-1:p:x', /region and an optional AWS profile/],
    ['a=aws-msk-iam:mars-1', /not an AWS region/],
    ['a=aws-msk-iam:eu-west-1:bad/profile', /profile name/],
    ['nope', /expects name=value\.$/],
  ])('refuses %s', (flag, message) => {
    expect(() => parseBrokerLogins([flag])).toThrow(message);
  });

  it('never echoes a value that may be a mistyped secret', () => {
    for (const flag of ['a=plain:u:hunter2!', 'a=oauthbearer:hunter2!', 'hunter2!']) {
      expect(() => parseBrokerLogins([flag])).not.toThrow(/hunter2/);
    }
  });
});

describe('--broker-tls', () => {
  it('keeps a source literally named __proto__', () => {
    expect(Object.keys(parsePairs('--x', ['__proto__=v']))).toEqual(['__proto__']);
  });

  it('refuses item names inherited from Object.prototype', () => {
    for (const name of ['constructor', 'toString', '__proto__']) {
      expect(() => parseBrokerTls([`x=${name}=ca.pem`])).toThrow(
        'each item is ca=<file>, cert=<file>, key=<file> or passphrase-env=<ENV>'
      );
    }
  });

  it('parses any subset of ca, cert, key and passphrase-env', () => {
    expect(
      parseBrokerTls([
        'a=ca=/etc/ca.pem',
        'b.kafka=cert=c.pem,key=k.pem,passphrase-env=KEY_PASS',
        'c=ca=ca.pem,cert=c.pem,key=dir=x/k.pem',
      ])
    ).toEqual({
      a: { caPath: '/etc/ca.pem' },
      'b.kafka': { certPath: 'c.pem', keyPath: 'k.pem', passphraseEnv: 'KEY_PASS' },
      c: { caPath: 'ca.pem', certPath: 'c.pem', keyPath: 'dir=x/k.pem' },
    });
    expect(parseBrokerTls(undefined)).toEqual({});
  });

  it.each([
    ['a=crt=c.pem', /each item is/],
    ['a=ca=x.pem,', /each item is/],
    ['a=ca', /each item is/],
    ['a=ca=', /ca needs a value/],
    ['a=ca=x.pem,ca=y.pem', /given twice/],
    ['a=cert=c.pem', /needs both cert= and key=/],
    ['a=key=k.pem', /needs both cert= and key=/],
    ['a=ca=x.pem,passphrase-env=PASS', /passphrase-env needs key=/],
    ['a=cert=c.pem,key=k.pem,passphrase-env=secret!', /environment variable name/],
    ['nope', /--broker-tls expects name=value\.$/],
  ])('refuses %s', (flag, message) => {
    expect(() => parseBrokerTls([flag])).toThrow(message);
  });

  it('never echoes a passphrase typed in place of a variable name', () => {
    expect(() => parseBrokerTls(['a=cert=c,key=k,passphrase-env=hunter2!'])).not.toThrow(/hunter2/);
  });
});

describe('parsePairs', () => {
  it('echoes the malformed pair only when allowed', () => {
    expect(() => parsePairs('--server', ['nope'])).toThrow(/got: nope/);
    expect(() => parsePairs('--x', ['nope'], false)).not.toThrow(/nope/);
  });
});
