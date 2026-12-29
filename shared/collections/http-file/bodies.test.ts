import { describe, expect, it } from 'vitest';
import { httpFileToCollection } from './convert';
import { readFileBodies } from './files';
import { parseHttpFile } from './parse';
import { httpFileBlock } from './plan';

const FILES: Record<string, string | Uint8Array> = {
  'a.json': '{"a":1}\n',
  'vars.json': '{"id":"{{id}}"}',
  'latin.txt': new Uint8Array([0xe9]),
  'image.png': new Uint8Array([0x89, 0x50, 0xff]),
};
const load = async (source: string) => {
  const doc = await readFileBodies(parseHttpFile(source), async (path) => {
    const file = FILES[path.replace('./', '')];
    if (file === undefined) throw new Error('no such file');
    return typeof file === 'string' ? new TextEncoder().encode(file) : file;
  });
  const { collection, plans } = httpFileToCollection(doc, { name: 'x' });
  const request = collection.items[0]?.request;
  if (request?.type !== 'http' || !plans[0]) throw new Error('no request');
  return { ...request, blocked: httpFileBlock(plans[0]), tokens: [...plans[0].tokens] };
};
const post = (body: string, type = 'application/json') =>
  load(`POST https://a.test\nContent-Type: ${type}\n\n${body}`);
const form = (part: string, body: string) =>
  post(
    `--b\nContent-Disposition: form-data; ${part}\n\n${body}\n--b--`,
    'multipart/form-data; boundary=b'
  );

describe('bodies from files', () => {
  it('sends < as bytes and <@ as text with variables', async () => {
    const raw = await post('< ./vars.json');
    expect(raw.body).toEqual({ type: 'binary', raw: btoa('{"id":"{{id}}"}') });
    expect(raw.tokens).toEqual([]);
    const expanded = await post('<@ ./vars.json');
    expect(expanded.body).toEqual({ type: 'json', raw: '{"id":"{{id}}"}' });
    expect(expanded.tokens).toEqual(['id']);
    expect((await post('<@latin1 ./latin.txt', 'text/plain')).body.raw).toBe('é');
  });

  it('puts a file between text', async () => {
    const { body, blocked } = await post('one {{x}}\n< ./a.json\ntwo', 'text/plain');
    expect(body).toEqual({ type: 'text', raw: 'one {{x}}\n{"a":1}\n\ntwo' });
    expect(blocked).toBeUndefined();
  });

  it.each([
    ['one\n< ./vars.json', /as it is/],
    ['one\n< ./image.png', /no UTF-8 text/],
    ['<@nope ./a.json', /no nope text/],
    ['< ./missing.json', /^line 4: .\/missing.json: no such file/],
    ['< ./{{f}}.json', /can't hold a variable/],
  ])('blocks %j', async (body, reason) => {
    expect((await post(body, 'text/plain')).blocked).toMatch(reason);
  });

  it('fills form parts', async () => {
    expect((await form('name="f"; filename="i.png"', '< ./image.png')).body.formData).toMatchObject(
      [{ key: 'f', type: 'file', fileName: 'i.png', value: 'iVD/' }]
    );
    // Without a file name in the text, it must not go out with one.
    expect((await form('name="f"', '< ./a.json')).body.formData).toMatchObject([
      { key: 'f', type: 'text', value: '{"a":1}\n' },
    ]);
  });

  it.each([
    ['name="f"; filename="a"', 'x {{y}}', /can't be replaced/],
    ['name="f"; filename="a"', '<@ ./vars.json', /can't be replaced/],
    ['name="f"', '< ./vars.json', /as it is/],
    ['name="f"', 'text\n< ./a.json', /not both/],
  ])('blocks the form part %s with %j', async (part, body, reason) => {
    expect((await form(part, body)).blocked).toMatch(reason);
  });
});
