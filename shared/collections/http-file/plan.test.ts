import { describe, expect, it } from 'vitest';
import { httpFileToCollection } from './convert';
import { httpFileHelper } from './dynamic';
import {
  httpEnvironmentNames,
  isHttpEnvironmentFile,
  privateEnvironmentFileNames,
  readHttpEnvironment,
} from './environment-file';
import { parseHttpFile } from './parse';
import { type HttpFileSendInput, httpFileBlock, resolveHttpFileSend } from './plan';
import { parseHttpFileReference, readHttpFileReference } from './references';

const plansOf = (source: string) =>
  httpFileToCollection(parseHttpFile(source), { name: 'x' }).plans;
const send = (source: string, input: Partial<HttpFileSendInput> = {}, index = -1) => {
  const plan = plansOf(source).at(index);
  if (!plan) throw new Error('no plan');
  return resolveHttpFileSend(plan, { known: {}, response: () => undefined, ...input });
};

describe('@variables', () => {
  it('work in any order, and are worked out with everything else known', () => {
    const source = '@base = {{host}}/v1\n@host = https://a.test\nGET {{base}}/x';
    expect(send(source).vars.base).toBe('https://a.test/v1');
    expect(send(source, { known: { host: 'http://b' } }).vars.base).toBe('http://b/v1');
    expect(send(source, { fallback: { host: 'http://c' }, forScript: true }).vars.host).toBe(
      'https://a.test'
    );
    expect(send('GET {{host}}', { fallback: { host: 'http://c' } }).vars.host).toBe('http://c');
  });

  it('take the nearest definition above the request, else one below', () => {
    const source = '@id = 1\nGET https://a.test/{{id}}\n###\n@id = 2\nGET https://a.test/{{id}}';
    expect(send(source, {}, 0).vars.id).toBe('1');
    expect(send(source, {}, 1).vars.id).toBe('2');
    expect(send('GET https://a.test/{{id}}\n###\n@id = 2', {}, 0).vars.id).toBe('2');
  });

  it('percent-encode {{%name}}', () => {
    expect(send('@n = a & b\nGET https://a.test/{{%n}}').vars['%n']).toBe('a%20%26%20b');
  });

  it('never expand a value that came from elsewhere', () => {
    const { vars } = send('@a = {{secret}}\nGET https://a.test/{{t}}', {
      known: { t: '{{a}} {{$processEnv X}}' },
      readEnvironment: () => ({ value: 'leak' }),
    });
    expect(vars.t).toBe('{{a}} {{$processEnv X}}');
  });

  it('refuse a cycle, unless a value from elsewhere breaks it', () => {
    const source = '@a = {{b}}\n@b = {{a}}\nGET https://a.test/{{a}}';
    expect(send(source).refusal).toContain('refers to itself (a → b → a)');
    expect(send(source, { known: { b: '1' } })).toMatchObject({ vars: { a: '1' } });
    expect(send(source, { known: { b: '1' } }).refusal).toBeUndefined();
  });

  it('name what has no value', () => {
    expect(send('GET https://a.test/{{nope}}')).toMatchObject({
      warnings: [
        { kind: 'unset-variable', message: '{{nope}} has no value and goes out as written' },
      ],
    });
  });
});

describe('values from an earlier response', () => {
  const login = '# @name login\nPOST https://a.test/login\n###\n';
  const get = 'GET https://a.test\nAuthorization: Bearer ';
  const reply =
    (body: string, status = 200) =>
    () => ({
      status,
      headers: { 'X-Id': '7' },
      body,
    });

  it('fill the request, also through a variable', () => {
    const input = { response: reply('{"token":"t1"}') };
    expect(send(`${login}${get}{{login.response.body.$.token}}`, input).vars).toEqual({
      'login.response.body.$.token': 't1',
    });
    expect(send(`${login}@t = {{login.response.headers.x-id}}\n${get}{{t}}`, input).vars.t).toBe(
      '7'
    );
  });

  it('stop the send when they are missing, but not when the variable is set elsewhere', () => {
    const source = `${login}@t = {{login.response.body.$.token}}\n${get}{{t}}`;
    expect(send(source).refusal).toMatch(/^not sent: login has no response yet/);
    expect(send(source, { response: reply('{}', 401) }).refusal).toBe(
      'not sent: login returned no value for $.token (status 401)'
    );
    expect(send(source, { known: { t: 'mine' } })).toMatchObject({ vars: { t: 'mine' } });
    expect(send(source, { known: { t: 'mine' } }).refusal).toBeUndefined();
  });

  it('mean the nearest request above', () => {
    const plans = plansOf(`${login}${login}${get}{{login.response.body.*}}`);
    expect(plans[2]?.needs[0]?.source).toBe(plans[1]);
  });

  it.each([
    [`${get}{{login.response.body.*}}\n###\n${login}`, 0, /comes later/],
    [`${get}{{login.response.body.*}}`, 0, /no request in this file/],
    [`${login}${get}{{login.request.body.*}}`, 1, /only the response/],
    [`${login}${get}{{login.response.body.//id}}`, 1, /can be read from a body/],
    [`${login}${get}{{login.response.body.$..id}}`, 1, /can be read from a body/],
  ])('block %j', (source, index, reason) => {
    const plan = plansOf(source)[index];
    expect(plan && httpFileBlock(plan)).toMatch(reason);
  });

  it.each([
    ['$.a.b', '2'],
    ["$['a']['c d'][0].e", 'x'],
    ['$["a"].b', '2'],
    ['a.b', '2'],
    ['asJson.$.a.b', '2'],
    ['$.a["c d"]', '[{"e":"x"}]'],
    ['$.none', undefined],
    ['$.a.empty', undefined],
    ['$.a.nil', undefined],
    ['$.constructor', undefined],
  ])('reads %s', (path, expected) => {
    const parsed = parseHttpFileReference(`r.response.body.${path}`);
    if (!parsed || 'error' in parsed) throw new Error('not read');
    const body = '{"a":{"b":2,"c d":[{"e":"x"}],"empty":"","nil":null}}';
    expect(readHttpFileReference(parsed.reference, { status: 200, headers: {}, body })).toBe(
      expected
    );
  });
});

describe('helpers', () => {
  it.each([
    ['$randomInt 5 6', /^5$/],
    ['$random.integer(5, 6)', /^5$/],
    ['$randomInt', /^\d{1,3}$/],
    ['$guid', /^[0-9a-f-]{36}$/],
    ['$random.uuid', /^[0-9a-f-]{36}$/],
    ['$datetime  rfc1123', / GMT$/],
  ])('%s', (name, expected) => {
    const helper = httpFileHelper(name);
    expect(helper.kind === 'value' && helper.make()).toMatch(expected);
  });

  it.each(['$randomInt 6 5', '$processEnv %X', '$constructor', '$datetime'])(
    'refuses %s',
    (name) => {
      expect(httpFileHelper(name).kind).toBe('unsupported');
    }
  );

  it('reads the machine only through the caller, and stops without a value', () => {
    const source = '@k = {{$processEnv KEY}}\nGET https://a.test/{{k}}';
    expect(send(source).refusal).toMatch(/can't be read here/);
    expect(send(source, { readEnvironment: () => ({ value: 'v' }) }).vars.k).toBe('v');
    expect(send(source, { readEnvironment: () => ({ refusal: 'not allowed' }) }).refusal).toBe(
      'not sent: not allowed'
    );
    expect(send(source, { known: { k: 'x' } }).refusal).toBeUndefined();
  });
});

describe('http-client.env.json', () => {
  const file = {
    $shared: { version: 'v1', host: 'shared' },
    dev: { host: 'dev', port: 80, key: { provider: 'AzureKeyVault', secretName: 'x' } },
  };

  it('is told apart by its shape', () => {
    expect(isHttpEnvironmentFile(file)).toBe(true);
    expect(isHttpEnvironmentFile({ host: 'x' })).toBe(false);
    expect(isHttpEnvironmentFile({ dev: { a: 'b' }, host: 'x' })).toBe(false);
    expect(isHttpEnvironmentFile({})).toBe(false);
  });

  it('puts $shared under the environment and private files on top', () => {
    const env = readHttpEnvironment(file, [{ dev: { host: 'mine', token: 's3cret' } }], 'dev');
    expect(env.variables).toEqual({ version: 'v1', host: 'mine', port: '80', token: 's3cret' });
    expect(env.secrets).toEqual(['mine', 's3cret']);
    expect(httpEnvironmentNames([file, { qa: {} }])).toEqual(['dev', 'qa']);
    expect(privateEnvironmentFileNames('http-client.env.json')).toEqual([
      'http-client.private.env.json',
      'http-client.env.json.user',
    ]);
  });

  it('stops a request that uses a Key Vault value', () => {
    const { unusable, variables } = readHttpEnvironment(file, [], 'dev');
    const { refusal } = send('@key = x\nGET https://a.test/{{key}}', {
      known: variables,
      unusable,
    });
    expect(refusal).toContain('AzureKeyVault');
    expect(send('GET https://a.test', { known: variables, unusable }).refusal).toBeUndefined();
  });
});

describe('variables that grow', () => {
  const doubling = Array.from({ length: 40 }, (_, i) => `@v${i + 1} = {{v${i}}}{{v${i}}}`);
  const source = ['@v0 = 0123456789', ...doubling].join('\n');

  it('stop the request that uses them, and no other', () => {
    expect(send(`${source}\nGET http://a/{{v40}}`).refusal).toContain('larger than 20 MB');
    expect(send(`${source}\nGET http://a/{{v1}}`)).toMatchObject({
      vars: { v1: '01234567890123456789' },
    });
    expect(send(`${source}\nGET http://a/{{v1}}`).refusal).toBeUndefined();
  });

  it('stop at a depth of 50', () => {
    const chain = Array.from({ length: 60 }, (_, i) => `@c${i + 1} = {{c${i}}}`).join('\n');
    const [plan] = plansOf(`@c0 = 1\n${chain}\nGET http://a/{{c60}}`);
    expect(plan?.issues).toMatchObject([{ kind: 'variable-limit', effect: 'blocks' }]);
    expect(send(`@c0 = 1\n${chain}\nGET http://a/{{c60}}`).refusal).toContain('inside each other');
  });
});

describe('what is only known when a request is due', () => {
  it('keeps the values of helpers when a send is worked out again', () => {
    const made = new Map<string, string>();
    const plan = plansOf('@a = {{$guid}}\n@b = {{%$guid}}\nGET http://a/{{a}}/{{b}}')[0];
    if (!plan) throw new Error('no plan');
    const once = () => resolveHttpFileSend(plan, { known: {}, response: () => undefined, made });
    const first = once().vars;
    expect(first.a).not.toBe(first.b);
    expect(once().vars).toEqual(first);
  });

  it('blocks a request whose missing value may come from an imported file', () => {
    const source = 'import ./x.http\n###\nGET http://a/{{b}}';
    expect(send(source).refusal).toContain(
      '{{b}} has no value, and may come from the file that line 1'
    );
    expect(send(source, { known: { b: '1' } }).refusal).toBeUndefined();
  });

  it.each([
    ['{{aws}}', /signed/],
    ['Basic {{creds}}', /name and password/],
    ['Basic {{token}}', /name and password/],
    ['Basic {{pat}}', /name and password/],
    ['Digest {{creds}}', /name and password/],
    ['Digest {{two}}', /name and password/],
    ['{{whole}}', /name and password/],
    ['Basic {{ unset }}', undefined],
    ['Digest {{unset}}', undefined],
    ['Digest {{unset}} hunter2', undefined],
    ['{{half}}', /name and password/],
    ['Digest username="me", {{unset}}', undefined],
    ['Digest username="{{user}}", response="{{user}}"', undefined],
    ['Basic {{encoded}}', undefined],
    ['Bearer {{creds}}', undefined],
  ])('checks Authorization: %s', (header, reason) => {
    const variables =
      '@aws = AWS id key region:x\n@token = sk:\n@pat = :pat\n@two = me pw\n@user = me\n@creds = me:pw\n@whole = Basic me pw\n@half = Digest {{unset}} hunter2\n@encoded = bWU6cHc=\n';
    const { refusal } = send(`${variables}GET http://a\nAuthorization: ${header}`);
    if (reason) expect(refusal).toMatch(reason);
    else expect(refusal).toBeUndefined();
  });

  it('names a missing value inside a variable, and a value that is not expanded', () => {
    expect(send('@a = {{b}}\nGET http://a/{{a}}').warnings).toMatchObject([
      { message: '{{b}} has no value and goes out as written' },
    ]);
    const kept = [{ kind: 'literal-value', message: expect.stringContaining('{{a}}') }];
    const literal = { a: '{{$guid}}' };
    expect(send('GET http://a/{{a}}', { known: literal }).warnings).toEqual(kept);
    expect(send('GET http://a/{{a}}', { fallback: literal }).warnings).toEqual(kept);
  });
});

it.each([
  'AWS id key',
  'Cognito {{user}} {{password}}',
  'Basic key:',
  'Basic {{key}}:',
  'Basic :{{pat}}',
])('knows from the text that Authorization: %s is not sent', (header) => {
  const [plan] = plansOf(`GET http://a\nAuthorization: ${header}`);
  expect(plan?.issues).toMatchObject([{ kind: 'authorization', effect: 'blocks', line: 1 }]);
});
