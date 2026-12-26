import { describe, expect, it } from 'vitest';
import type { HttpRequest, ResponseVariable } from '@/types';
import { brunoResponseVariableLosses } from '../brunoResponseVariables';
import {
  bruAuthToInternal,
  bruHeaders,
  bruResponseVariables,
  warnUnmappedBruBlocks,
} from '../importers/brunoParts';
import type { ImportWarning } from '../importers/types';

/** Malformed and partial `.bru` JSON: a hand-edited file must import, not throw. */
describe('Bruno request parts', () => {
  it('reads headers, blanking fields that are not text', () => {
    expect(bruHeaders('no')).toEqual([]);
    expect(
      bruHeaders([null, { name: 'a', value: 'b' }, { name: 1, value: 2, enabled: false }])
    ).toMatchObject([
      { key: 'a', value: 'b', enabled: true },
      { key: '', value: '', enabled: false },
    ]);
  });

  it('reads post-response variables, blanking fields that are not text', () => {
    expect(bruResponseVariables({})).toEqual([]);
    expect(bruResponseVariables({ vars: { res: 'no' } })).toEqual([]);
    expect(
      bruResponseVariables({
        vars: {
          res: [
            'no',
            { name: 'token', value: 'res.body.token' },
            { name: 1, value: 2, local: true, enabled: false },
          ],
        },
      })
    ).toMatchObject([
      { name: 'token', expression: 'res.body.token', scope: 'runtime', enabled: true },
      { name: '', expression: '', scope: 'request', enabled: false },
    ]);
  });

  it('warns about each block that was left out, and only those', () => {
    const constructs = (bru: Record<string, unknown>, mapsResponseVariables = false) => {
      const warnings: ImportWarning[] = [];
      warnUnmappedBruBlocks(bru, 'R', warnings, mapsResponseVariables);
      return warnings.length;
    };
    const full = { vars: { req: [{}], res: [{}] }, assertions: [{}] };
    expect(constructs(full)).toBe(3);
    expect(constructs(full, true)).toBe(2);
    expect(constructs({ vars: { req: [], res: [] }, assertions: [] })).toBe(0);
    expect(constructs({})).toBe(0);
  });

  it('names each part of a response variable a .bru file cannot hold', () => {
    const row = { id: '1', name: 'a', expression: 'res.status', enabled: true };
    const messages = (rows: ResponseVariable[]) =>
      brunoResponseVariableLosses({ responseVariables: rows } as HttpRequest, 'r.bru', 'R').map(
        (w) => w.message
      );
    expect(messages([{ ...row, scope: 'runtime' }])).toEqual([]);
    expect(messages([{ ...row, scope: 'runtime', name: 'has space' }])).toEqual([
      expect.stringContaining('multi-line expression'),
    ]);
    expect(messages([{ ...row, scope: 'collection', description: 'why' }])).toEqual([
      expect.stringContaining('environment or collection scope'),
      'response variable descriptions',
    ]);
  });

  it('maps every OAuth 2 grant Bruno writes, and leaves out what the file left out', () => {
    const grant = (grantType?: string) =>
      bruAuthToInternal({ oauth2: { grantType } }, 'oauth2', 'R', []).oauth2;
    expect(grant('authorization_code')?.grantType).toBe('authorization_code');
    expect(grant('client_credentials')?.grantType).toBe('client_credentials');
    expect(grant('password')?.grantType).toBe('password');
    expect(grant('device_code')?.grantType).toBe('device_code');
    expect(grant('device_authorization')?.grantType).toBe('device_code');
    expect(grant('something-else')).toEqual({ accessToken: '' });
    expect(grant()).toEqual({ accessToken: '' });
  });

  it('defaults an AWS region and service, and keeps optional OAuth 1 and NTLM fields', () => {
    const auth = (type: string, block?: Record<string, unknown>) =>
      bruAuthToInternal(block && { [type]: block }, type, 'R', []);
    expect(auth('awsv4').awsSignature).toMatchObject({
      region: 'us-east-1',
      service: 'execute-api',
    });
    expect(auth('awsv4').awsSignature).not.toHaveProperty('sessionToken');
    expect(auth('awsv4', { sessionToken: 'ST' }).awsSignature?.sessionToken).toBe('ST');
    expect(auth('oauth1', { nonce: 'n', timestamp: '1', realm: 'r' }).oauth1).toEqual({
      consumerKey: '',
      consumerSecret: '',
      nonce: 'n',
      timestamp: '1',
      realm: 'r',
    });
    expect(auth('ntlm', { username: 'u', workstation: 'WS' }).ntlm).toEqual({
      username: 'u',
      password: '',
      workstation: 'WS',
    });
  });
});
