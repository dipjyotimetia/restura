import { parseMultipartText } from '@shared/collections/multipart-text';
import { describe, expect, it } from 'vitest';
import { parseHarImport } from '../importers/har';

const B = '----WebKitFormBoundaryX';
const part = (head: string, body: string) => `--${B}\r\n${head}\r\n\r\n${body}\r\n`;
const field = (name: string, body: string) =>
  part(`Content-Disposition: form-data; name="${name}"`, body);
const file = (fileName: string, body: string, type = 'text/plain') =>
  part(
    `Content-Disposition: form-data; name="f"; filename="${fileName}"\r\nContent-Type: ${type}`,
    body
  );
const form = (...parts: string[]) => `${parts.join('')}--${B}--\r\n`;

const har = (...requests: object[]) =>
  parseHarImport(
    JSON.stringify({ log: { version: '1.2', entries: requests.map((request) => ({ request })) } })
  );
const post = (postData: object, headers: object[] = []) => ({
  method: 'POST',
  url: 'https://api.example.test/upload',
  headers: [{ name: 'Content-Type', value: `multipart/form-data; boundary=${B}` }, ...headers],
  postData: { mimeType: `multipart/form-data; boundary=${B}`, ...postData },
});
const only = (preview: ReturnType<typeof har>) => {
  const entry = preview.groups[0]?.entries[0];
  if (!entry) throw new Error('no entry');
  return entry.request;
};

describe('multipart bodies in a HAR', () => {
  it('reads the fields and files Chrome writes only as text', () => {
    const preview = har(
      post({
        text: form(
          field('t', 'line 1\r\nline 2'),
          field('password', 'hunter2'),
          file('a %22b%22.txt', 'höhe'),
          file('photo.png', '', 'image/png'),
          file('raw.bin', '\uFFFD\uFFFD', 'application/octet-stream'),
          file('', '', 'application/octet-stream')
        ),
      })
    );
    const { body, headers } = only(preview);
    expect(headers).toEqual([]);
    expect(body.type).toBe('form-data');
    expect(body.formData).toMatchObject([
      { key: 't', value: 'line 1\r\nline 2', type: 'text' },
      { key: 'password', type: 'text' },
      {
        key: 'f',
        type: 'file',
        fileName: 'a "b".txt',
        contentType: 'text/plain',
        value: Buffer.from('höhe').toString('base64'),
      },
      { type: 'file', fileName: 'photo.png', contentType: 'image/png', value: '' },
      { type: 'file', fileName: 'raw.bin', value: '' },
      { type: 'file', fileName: '', value: '' },
    ]);
    expect(JSON.stringify(preview)).not.toContain('hunter2');
    expect(preview.warnings).toEqual([
      expect.objectContaining({ detail: expect.stringContaining('"photo.png" was captured') }),
      expect.objectContaining({ detail: expect.stringContaining('"raw.bin" was captured') }),
    ]);
  });

  it('packs the contents of a file that is listed in params', () => {
    const { body } = only(har(post({ params: [{ name: 'f', value: 'abc', fileName: 'a.txt' }] })));
    expect(body.formData?.[0]).toMatchObject({ type: 'file', value: btoa('abc') });
  });

  it('keeps text it cannot split, with the captured boundary', () => {
    const { body, headers } = only(har(post({ text: 'not a form' })));
    expect(body).toEqual({ type: 'text', raw: 'not a form' });
    expect(headers).toHaveLength(1);
  });

  it('says why an entry is not ticked, and tells requests apart by their headers', () => {
    const upload = (value: string) =>
      post({ text: form(field('t', '1')) }, [{ name: 'X-Tenant', value }]);
    const asset = { method: 'GET', url: 'https://api.example.test/a.css', headers: [] };
    const { groups } = har(upload('a'), upload('b'), upload('a'), asset);
    expect(groups[0]?.entries.map((e) => [e.selected, e.unselectedReason])).toEqual([
      [true, undefined],
      [true, undefined],
      [false, 'duplicate'],
      [false, 'asset'],
    ]);
  });
});

describe('parseMultipartText', () => {
  it('accepts LF line ends and a body without a closing delimiter', () => {
    const text =
      '--b\nContent-Disposition: form-data; name="a"\n\n1\n--bx\n--b\nContent-Disposition: form-data; name="b"\n\n';
    expect(parseMultipartText(text)).toEqual([
      { name: 'a', content: '1\n--bx' },
      { name: 'b', content: '' },
    ]);
  });

  it('refuses what is not form data', () => {
    expect(parseMultipartText('')).toBeUndefined();
    expect(parseMultipartText('--b\r\nContent-Type: text/plain\r\n\r\nx\r\n--b--')).toBeUndefined();
    expect(parseMultipartText('--b x\r\n')).toBeUndefined();
  });

  it('reads a part that stops after its headers as empty', () => {
    const head = '--b\r\nContent-Disposition: form-data; name="a"';
    for (const text of [head, `${head}\r\n`, `${head}\r\n\r\n--b--`]) {
      expect(parseMultipartText(text), text).toEqual([{ name: 'a', content: '' }]);
    }
  });
});
