import { describe, expect, it } from 'vitest';
import {
  contentDispositionFileName,
  downloadExtension,
  downloadFileName,
  downloadMime,
  filterHeaders,
  headersToText,
} from './responseFiles';

const headers: Array<[string, string | string[]]> = [
  ['content-type', 'application/json'],
  ['set-cookie', ['a=1; Path=/', 'session=xyz; HttpOnly']],
  ['x-request-id', 'abc'],
];

describe('response headers', () => {
  it('filters by name or any value, case-insensitively', () => {
    expect(filterHeaders(headers, 'JSON').map(([k]) => k)).toEqual(['content-type']);
    expect(filterHeaders(headers, 'session').map(([k]) => k)).toEqual(['set-cookie']);
    expect(filterHeaders(headers, 'x-req').map(([k]) => k)).toEqual(['x-request-id']);
    expect(filterHeaders(headers, '  ')).toBe(headers);
  });

  it('copies all headers with one line per set-cookie value', () => {
    expect(headersToText(headers)).toBe(
      'content-type: application/json\nset-cookie: a=1; Path=/\nset-cookie: session=xyz; HttpOnly\nx-request-id: abc'
    );
  });
});

describe('response downloads', () => {
  it('picks extensions for binary, CSV and text languages', () => {
    const opts = { isBase64: false, language: 'json', isCsv: false };
    expect(downloadExtension('image/png', { ...opts, isBase64: true })).toBe('png');
    expect(downloadExtension('text/csv', { ...opts, isCsv: true })).toBe('csv');
    expect(downloadExtension('application/json', opts)).toBe('json');
    expect(downloadExtension('text/html', { ...opts, language: 'html' })).toBe('html');
    expect(downloadExtension('application/xml', { ...opts, language: 'xml' })).toBe('xml');
    expect(downloadExtension('text/plain', { ...opts, language: 'text' })).toBe('txt');
  });

  it.each([
    ['application/octet-stream', 'bin'],
    ['application/x-protobuf', 'bin'],
    ['', 'bin'],
    ['application/x-tar', 'tar'],
    ['font/ttf', 'ttf'],
    ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'],
  ])('names a binary %s file .%s', (type, extension) => {
    expect(downloadExtension(type, { isBase64: true, language: 'text', isCsv: false })).toBe(
      extension
    );
  });

  it.each([
    ['attachment; filename="report 2026.pdf"', 'report 2026.pdf'],
    ['attachment; filename=plain.csv; size=12', 'plain.csv'],
    [
      `attachment; filename="fallback.txt"; filename*=UTF-8''na%C3%AFve%20file.txt`,
      'naïve file.txt',
    ],
    [`attachment; filename*=UTF-8''%E0%A4%A; filename="ok.txt"`, 'ok.txt'],
    ['attachment; filename="a \\"b\\" c.txt"', 'a b c.txt'],
    ['attachment; filename="../../etc/passwd"', 'passwd'],
    ['attachment; filename="C:\\\\Users\\\\x\\\\run.bat"', 'run.bat'],
    ['attachment; filename=".."', undefined],
    ['attachment; filename="photo\u202egnp.exe"', 'photo gnp.exe'],
    [`attachment; filename*=ISO-8859-1''caf%E9.txt`, 'café.txt'],
    [`attachment; filename*=UTF-16''x.txt; filename="ok.txt"`, 'ok.txt'],
    ['inline', undefined],
    [undefined, undefined],
  ])('reads the file name of %s', (header, name) => {
    expect(contentDispositionFileName(header)).toBe(name);
  });

  it('caps a long suggested name without losing its extension', () => {
    const name = contentDispositionFileName(`attachment; filename="${'x'.repeat(500)}.tar"`);
    expect(name).toBe(`${'x'.repeat(196)}.tar`);
  });

  it('keeps the response MIME type, defaulting by encoding', () => {
    expect(downloadMime('application/json; charset=utf-8', false)).toBe(
      'application/json; charset=utf-8'
    );
    expect(downloadMime('', false)).toBe('text/plain;charset=utf-8');
    expect(downloadMime(' ', true)).toBe('application/octet-stream');
  });

  it('builds a safe file name from the request name', () => {
    expect(downloadFileName('Get users', 'json')).toBe('Get users.json');
    expect(downloadFileName('../../etc/passwd', 'txt')).toBe('etc passwd.txt');
    expect(downloadFileName('a<b>:c|d?\u0007e', 'txt')).toBe('a b c d e.txt');
    expect(downloadFileName('...', 'txt')).toBe('response.txt');
    expect(downloadFileName(undefined, 'bin')).toBe('response.bin');
    expect(downloadFileName('x'.repeat(200), 'json')).toBe(`${'x'.repeat(80)}.json`);
  });
});
