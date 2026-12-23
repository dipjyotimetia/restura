import { describe, expect, it } from 'vitest';
import { openCollectionSchema } from '../../opencollection/schemas';
import { ocToInternal } from '../../opencollection/to-internal';
import { countCollectionInlineSecrets, redactCollectionSecrets } from '../collection-redaction';

const SECRET = 'plaintext-credential';

function importItem(item: Record<string, unknown>) {
  return ocToInternal(
    openCollectionSchema.parse({
      opencollection: '1.0.0',
      info: { name: 'C' },
      items: [{ info: { type: 'http', name: 'R' }, ...item }],
    })
  );
}

const http = (body: unknown) => ({ http: { method: 'POST', url: 'https://x.test', body } });
const rows = [
  { name: 'password', value: SECRET, type: 'text' },
  { name: 'token', value: '{{token}}', type: 'text' },
  { name: 'note', value: 'keep me', type: 'text' },
];

/** The verbatim `_oc` bags hold the imported document, so form rows live there too. */
describe('form rows in OpenCollection bags', () => {
  it.each([
    ['url-encoded', http({ type: 'form-urlencoded', data: rows })],
    ['multipart', http({ type: 'multipart-form', data: rows })],
    ["Restura's multipartForm", http({ multipartForm: { parts: rows } })],
    ["Restura's formUrlEncoded", http({ formUrlEncoded: { parts: rows } })],
    [
      'an unselected body variant',
      http([
        { title: 'a', selected: true, body: { type: 'json', data: '{}' } },
        { title: 'b', body: { type: 'form-urlencoded', data: rows } },
      ]),
    ],
    [
      'a saved example',
      {
        ...http(undefined),
        examples: [{ name: 'e', request: { body: { type: 'form-urlencoded', data: rows } } }],
      },
    ],
    [
      "a saved example's headers",
      {
        ...http(undefined),
        examples: [{ name: 'e', request: { headers: [...rows] } }],
      },
    ],
  ])('blanks and counts a credential in %s', (_name, item) => {
    const collection = importItem(item);
    expect(countCollectionInlineSecrets(collection)).toBeGreaterThan(0);
    const redacted = JSON.stringify(redactCollectionSecrets(collection));
    expect(redacted).not.toContain(SECRET);
    expect(redacted).toContain('{{token}}');
    expect(redacted).toContain('keep me');
  });

  it('leaves file rows and other `data` alone', () => {
    const body = {
      type: 'multipart-form',
      data: [{ name: 'token', type: 'file', value: '/tmp/token.txt' }],
    };
    const collection = importItem(http(body));
    expect(JSON.stringify(redactCollectionSecrets(collection))).toContain('/tmp/token.txt');
    expect(countCollectionInlineSecrets(collection)).toBe(0);
  });
});
