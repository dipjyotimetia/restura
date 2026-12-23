import { describe, expect, it } from 'vitest';
import type { Collection } from '@/types';
import { buildDocModel } from './docGenerator';

function docFor(body: { type: string; raw?: string }) {
  const collection = {
    id: 'c',
    name: 'C',
    items: [
      {
        id: 'i',
        type: 'request',
        name: 'R',
        request: {
          id: 'r',
          name: 'R',
          type: 'http',
          method: 'POST',
          url: 'https://example.com',
          headers: [],
          params: [],
          body,
          auth: { type: 'none' },
        },
      },
    ],
  } as unknown as Collection;
  return buildDocModel(collection).operations[0]!;
}

describe('docGenerator body redaction', () => {
  it('hides a JSON or GraphQL body it cannot parse when that names a credential', () => {
    const shown = (type: string, raw: string) => JSON.stringify(docFor({ type, raw }));
    expect(shown('json', '{"id":{{id}},"password":"hunter2"}')).not.toContain('hunter2');
    expect(shown('graphql', 'mutation { login(password: "hunter2") }')).not.toContain('hunter2');
    expect(shown('graphql', 'query { users { id } }')).toContain('users');
  });

  it('redacts nested secret-named JSON keys, keeps others and {{var}}', () => {
    const op = docFor({
      type: 'json',
      raw: JSON.stringify({
        user: 'bob',
        password: 'hunter2',
        nested: [{ api_key: 'k', id: '{{id}}' }],
      }),
    });
    const parsed = JSON.parse(op.body!);
    expect(parsed.user).toBe('bob');
    expect(parsed.password).toBe('••••••');
    expect(parsed.nested[0].api_key).toBe('••••••');
    expect(parsed.nested[0].id).toBe('{{id}}');
    expect(op.body).not.toContain('hunter2');
  });

  it('redacts secret fields in urlencoded bodies', () => {
    const op = docFor({ type: 'x-www-form-urlencoded', raw: 'name=bob&client_secret=abc&x=1' });
    expect(op.body).toBe('name=bob&client_secret=••••••&x=1');
  });

  it('passes non-JSON bodies through untouched', () => {
    const op = docFor({ type: 'text', raw: 'password=hunter2 plain text' });
    expect(op.body).toBe('password=hunter2 plain text');
  });
});
