import { describe, expect, it } from 'vitest';
import type { HttpRequest } from '@/types';
import { importHttpFile } from '../importers/http-file';

const load = (source: string) => {
  const { collection, warnings } = importHttpFile(source);
  return { request: collection.items[0]?.request as HttpRequest, warnings };
};
const post = (contentType: string, body: string) =>
  load(`### R\nPOST http://h/\nContent-Type: ${contentType}\nX-Own: 1\n\n${body}\n`);

describe('.http bodies as REST Client and JetBrains send them', () => {
  it('reads a multipart form into rows', () => {
    const { request, warnings } = post(
      'multipart/form-data; boundary=b',
      [
        '--b',
        'Content-Disposition: form-data; name="note"',
        '',
        'one',
        'two',
        '--b',
        'Content-Disposition: form-data; name="doc"; filename="a.json"',
        'Content-Type: application/json',
        '',
        '{"a":1}',
        '--b',
        'Content-Disposition: form-data; name="img"; filename="1.png"',
        '',
        '< ./1.png',
        '--b--',
      ].join('\n')
    );
    expect(request.headers.map((h) => h.key)).toEqual(['X-Own']);
    expect(request.body.type).toBe('form-data');
    expect(request.body.formData).toMatchObject([
      { key: 'note', value: 'one\r\ntwo', type: 'text' },
      {
        key: 'doc',
        value: btoa('{"a":1}'),
        type: 'file',
        fileName: 'a.json',
        contentType: 'application/json',
      },
      { key: 'img', value: '', type: 'file', fileName: '1.png' },
    ]);
    expect(warnings).toEqual([{ kind: 'unresolved-file', option: 'R', path: './1.png' }]);
  });

  it('gives any other multipart body CRLF line ends', () => {
    expect(post('multipart/mixed; boundary=b', '--b\n\nx\n--b--').request.body).toEqual({
      type: 'text',
      raw: '--b\r\n\r\nx\r\n--b--\r\n',
    });
    const loose = post('multipart/form-data; boundary=b', 'no parts');
    expect(loose.request.body).toEqual({ type: 'text', raw: 'no parts\r\n' });
    expect(loose.request.headers).toHaveLength(2);
  });

  it('joins a form body written over several lines', () => {
    const form = 'application/x-www-form-urlencoded';
    expect(post(form, 'a=1\n  &b=2&\nc=3').request.body.raw).toBe('a=1&b=2&c=3');
    expect(post(form, 'a=1\n2').request.body.raw).toBe('a=1\n2');
  });
});

describe('.http Authorization headers', () => {
  const auth = (value: string) => {
    const { request } = load(`GET http://h/\nauthorization: ${value}\n`);
    return { auth: request.auth, headers: request.headers.map((h) => h.value) };
  };

  it.each([
    ['Basic user pass word', 'basic', 'user', 'pass word'],
    ['basic user:pa:ss', 'basic', 'user', 'pa:ss'],
    ['Basic {{ user }} {{ pw }}', 'basic', '{{ user }}', '{{ pw }}'],
    ['Digest user pass', 'digest', 'user', 'pass'],
  ])('encodes the name and password of "%s"', (value, type, username, password) => {
    expect(auth(value)).toEqual({ auth: { type, [type]: { username, password } }, headers: [] });
  });

  it.each([
    'Basic dXNlcjpwYXNz',
    'Basic {{ token }}',
    'Digest username="u", realm="r"',
    'Bearer a b',
  ])('keeps "%s" as it is', (value) => {
    expect(auth(value)).toEqual({ auth: { type: 'none' }, headers: [value] });
  });

  it('marks a query name written without `=`', () => {
    const { params } = load('GET http://h/service?wsdl&a=\n').request;
    expect(params[0]).toHaveProperty('nameOnly', true);
    expect(params[1]).not.toHaveProperty('nameOnly');
  });
});
