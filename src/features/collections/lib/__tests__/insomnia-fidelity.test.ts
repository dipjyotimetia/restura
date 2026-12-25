import { describe, expect, it } from 'vitest';
import { LosslessNumber } from '@/lib/shared/losslessJson';
import type { AuthConfig, Collection, CollectionItem, HttpRequest } from '@/types';
import { exportToInsomnia } from '../exporters';
import { importInsomniaCollection } from '../importers/insomnia';
import { convertInsomniaAuth } from '../importers/insomniaAuth';
import { parseImportFileContent } from '../importers/safeText';
import type { ImportWarning } from '../importers/types';

const v4 = (...resources: object[]) =>
  importInsomniaCollection({ _type: 'export', __export_format: 4, resources });
const v5 = (...collection: object[]) =>
  importInsomniaCollection({ type: 'collection.insomnia.rest/5.0', name: 'V5', collection });
const requestIn = (collection: Collection, name: string): HttpRequest => {
  const all = (items: CollectionItem[]): CollectionItem[] =>
    items.flatMap((i) => [i, ...all(i.items ?? [])]);
  const request = all(collection.items).find((i) => i.name === name)?.request;
  if (!request) throw new Error(`no request ${name}`);
  return request as HttpRequest;
};
const headers = (request: HttpRequest) => request.headers.map((h) => `${h.key}: ${h.value}`);
const row = (name: string, value: string, disabled = false) => ({ name, value, disabled });

describe('Insomnia folder headers', () => {
  it('reach the requests below from v4 folders, closest first', () => {
    const req = (_id: string, parentId: string, own: object[] = []) => ({
      _id,
      _type: 'request',
      name: _id,
      url: 'http://h/',
      parentId,
      headers: own,
    });
    const { collection, warnings } = v4(
      { _id: 'w', _type: 'workspace', name: 'W' },
      {
        _id: 'f1',
        _type: 'request_group',
        name: 'F1',
        parentId: 'w',
        headers: [row('X-Fold', '{{ _.team }}'), row('X-Off', '1', true), row('X-Both', 'f1')],
      },
      {
        _id: 'f2',
        _type: 'request_group',
        name: 'F2',
        parentId: 'f1',
        headers: [row('x-both', 'f2')],
      },
      req('root', 'w'),
      req('inner', 'f2', [row('X-Own', '1')]),
      { ...req('socket', 'f1'), _type: 'websocket_request', url: 'ws://h/' }
    );
    expect(headers(requestIn(collection, 'root'))).toEqual([]);
    expect(headers(requestIn(collection, 'inner'))).toEqual([
      'X-Fold: {{team}}',
      'x-both: f2',
      'X-Own: 1',
    ]);
    expect(headers(requestIn(collection, 'socket'))).toEqual(['X-Fold: {{team}}', 'X-Both: f1']);
    expect(warnings).toEqual([]);
  });

  it('reach the requests below from v5 folders', () => {
    const { collection } = v5({
      name: 'F',
      headers: [row('X-Fold', '1')],
      children: [{ name: 'R', url: 'http://h/', method: 'GET' }],
    });
    expect(headers(requestIn(collection, 'R'))).toEqual(['X-Fold: 1']);
  });
});

describe('Insomnia numbers', () => {
  const variables = '{\n  "id": 12345678901234567890,\n  "f": 1.0\n}';

  it('are kept in GraphQL variables, in both directions', () => {
    const { collection } = v5({
      name: 'G',
      url: 'http://h/',
      method: 'POST',
      body: { mimeType: 'application/graphql', text: `{"query":"{ a }","variables":${variables}}` },
    });
    const { body } = requestIn(collection, 'G');
    expect(body.graphqlVariables).toBe(variables);
    const text = exportToInsomnia(collection).resources.find((r) => r._type === 'request')?.body
      ?.text;
    expect(text).toContain('{"id":12345678901234567890,"f":1.0}');
  });

  it('are kept in environments and form rows', () => {
    const file = `{"type":"collection.insomnia.rest/5.0","collection":[
      {"name":"R","url":"http://h/","parameters":[{"name":"id","value":9007199254740993}]}],
      "environments":{"data":{"id":12345678901234567890,"nested":{"n":5},"list":[9007199254740993]}}}`;
    const { collection, environments } = importInsomniaCollection(
      parseImportFileContent(file, 'x.json', 'insomnia')
    );
    expect(requestIn(collection, 'R').params[0]?.value).toBe('9007199254740993');
    expect(environments?.[0]?.variables.map((v) => `${v.key}=${v.value}`)).toEqual([
      'id=12345678901234567890',
      'nested.n=5',
      'list=[9007199254740993]',
    ]);
    const folder = { name: 'F', children: [], environment: { id: new LosslessNumber('1e400') } };
    expect(v5(folder).collection.items[0]?.variables?.[0]?.value).toBe('1e400');
  });
});

describe('Insomnia auth', () => {
  const convert = (auth: Record<string, unknown>) => {
    const warnings: ImportWarning[] = [];
    return { auth: convertInsomniaAuth(auth, 'R', warnings), warnings };
  };

  it('keeps the prefix of a bearer token', () => {
    const bearer = (prefix?: string) =>
      convert({ type: 'bearer', token: 't', ...(prefix === undefined ? {} : { prefix }) }).auth;
    expect(bearer()).toEqual({ type: 'bearer', bearer: { token: 't' } });
    expect(bearer(' ')).toEqual({ type: 'bearer', bearer: { token: 't' } });
    expect(bearer('Token')).toEqual({
      type: 'oauth2',
      oauth2: { accessToken: 't', tokenType: 'Token' },
    });
    expect(bearer('NO_PREFIX')).toEqual({
      type: 'api-key',
      apiKey: { key: 'Authorization', value: 't', in: 'header' },
    });
  });

  it('keeps the prefix of an OAuth 2.0 token, or says that it cannot', () => {
    expect(convert({ type: 'oauth2', tokenPrefix: 'Token' }).auth.oauth2?.tokenType).toBe('Token');
    expect(convert({ type: 'oauth2', tokenPrefix: 'Bearer' }).auth.oauth2).toEqual({
      accessToken: '',
    });
    expect(convert({ type: 'oauth2', tokenPrefix: 'NO_PREFIX' }).warnings).toMatchObject([
      { construct: 'insomnia-token-prefix' },
    ]);
  });

  it('maps NTLM, AWS and OAuth 1.0', () => {
    expect(convert({ type: 'ntlm' }).auth.ntlm).toEqual({ username: '', password: '' });
    expect(convert({ type: 'iam' }).auth.awsSignature).toEqual({
      accessKey: '',
      secretKey: '',
      region: 'us-east-1',
      service: 'execute-api',
    });
    expect(convert({ type: 'oauth1' }).auth.oauth1).toEqual({
      consumerKey: '',
      consumerSecret: '',
    });
    expect(convert({ type: 'oauth1', signatureMethod: 'RSA-SHA1' })).toEqual({
      auth: { type: 'none' },
      warnings: [{ kind: 'unsupported-auth', authType: 'oauth1 (RSA-SHA1)', requestName: 'R' }],
    });
  });

  it.each<AuthConfig>([
    { type: 'digest', digest: { username: 'u', password: 'p' } },
    { type: 'ntlm', ntlm: { username: 'u', password: 'p' } },
    {
      type: 'aws-signature',
      awsSignature: {
        accessKey: 'a',
        secretKey: 's',
        region: 'r',
        service: 'x',
        sessionToken: 't',
      },
    },
    {
      type: 'oauth1',
      oauth1: {
        consumerKey: 'k',
        consumerSecret: 's',
        accessToken: 't',
        accessTokenSecret: 'ts',
        signatureMethod: 'HMAC-SHA256',
        realm: 'r',
        nonce: 'n',
        timestamp: '1',
      },
    },
    { type: 'oauth2', oauth2: { accessToken: 't', tokenType: 'Token' } },
  ])('comes back from an export: $type', (auth) => {
    const request = { ...requestIn(v5({ name: 'R', url: 'http://h/' }).collection, 'R'), auth };
    const out = exportToInsomnia({
      id: 'c',
      name: 'C',
      items: [{ id: 'i', name: 'R', type: 'request', request }],
    });
    expect(requestIn(importInsomniaCollection(out).collection, 'R').auth).toEqual(auth);
  });
});

describe('Insomnia losses', () => {
  it('names the files of a form it cannot read, by their own name in the row', () => {
    const { collection, warnings } = v5({
      name: 'R',
      url: 'http://h/',
      body: {
        mimeType: 'multipart/form-data',
        params: [
          { name: 'a', type: 'file', fileName: '/Users/x/a.png' },
          { name: 'b', type: 'file', fileName: 'C:\\docs\\b.txt' },
          { name: 'c', type: 'file' },
          { name: 'd', value: '1' },
        ],
      },
    });
    expect(requestIn(collection, 'R').body.formData?.map((r) => r.fileName)).toEqual([
      'a.png',
      'b.txt',
      undefined,
      undefined,
    ]);
    expect(warnings).toEqual([
      { kind: 'unresolved-file', option: 'R: a', path: '/Users/x/a.png' },
      { kind: 'unresolved-file', option: 'R: b', path: 'C:\\docs\\b.txt' },
    ]);
  });

  it('says when several collections were merged', () => {
    const { warnings } = v4(
      { _id: 'w1', _type: 'workspace', name: 'One' },
      { _id: 'w2', _type: 'workspace' }
    );
    expect(warnings).toMatchObject([
      { construct: 'insomnia-workspaces', detail: expect.stringContaining('One, unnamed') },
    ]);
  });

  it('keeps the redirect setting of either version', () => {
    const req = { _id: 'r', _type: 'request', name: 'R', url: 'http://h/' };
    const settings = (collection: Collection) => requestIn(collection, 'R').settings;
    expect(settings(v4({ ...req, settingFollowRedirects: 'off' }).collection)).toEqual({
      followRedirects: false,
    });
    expect(settings(v4({ ...req, settingFollowRedirects: 'global' }).collection)).toBeUndefined();
    const own = { name: 'R', url: 'http://h/', settings: { followRedirects: 'on' } };
    expect(settings(v5(own).collection)).toEqual({ followRedirects: true });
  });
});
