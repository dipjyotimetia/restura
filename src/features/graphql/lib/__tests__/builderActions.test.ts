import { beforeEach, describe, expect, it, vi } from 'vitest';

const toast = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

const resolveText = vi.hoisted(() => vi.fn((t: string) => t.replace('{{host}}', 'example.com')));
vi.mock('../subscriptionAuth', () => ({ createSubscriptionTextResolver: () => resolveText }));

import { buildSchema } from 'graphql';
import { downloadSchemaSDL, prettifyQuery, resolveSubscriptionPayload } from '../builderActions';

beforeEach(() => {
  toast.info.mockReset();
  toast.error.mockReset();
});

describe('resolveSubscriptionPayload', () => {
  it('resolves variables in the query and parses the variables JSON', () => {
    const out = resolveSubscriptionPayload('subscription { a(h: "{{host}}") }', '{"n": 1}');
    expect(out.query).toBe('subscription { a(h: "example.com") }');
    expect(out.variables).toEqual({ n: 1 });
  });

  it('treats empty variables text as an empty object', () => {
    expect(resolveSubscriptionPayload('subscription { a }', '').variables).toEqual({});
  });

  it('throws on invalid variables JSON', () => {
    expect(() => resolveSubscriptionPayload('subscription { a }', '{nope')).toThrow();
  });
});

describe('prettifyQuery', () => {
  it('returns null for an empty or blank query without a toast', () => {
    expect(prettifyQuery('   ')).toBeNull();
    expect(toast.info).not.toHaveBeenCalled();
  });

  it('skips a query with comments and tells the user why', () => {
    expect(prettifyQuery('# hi\n{ a }')).toBeNull();
    expect(toast.info).toHaveBeenCalledWith(
      'Query not formatted',
      expect.objectContaining({ description: expect.stringContaining('# comments') })
    );
  });

  it('formats a plain query', () => {
    expect(prettifyQuery('{a b}')).toBe('{\n  a\n  b\n}');
  });
});

describe('downloadSchemaSDL', () => {
  it('shows an error when there is no schema', () => {
    downloadSchemaSDL(null);
    downloadSchemaSDL(undefined);
    expect(toast.error).toHaveBeenCalledTimes(2);
    expect(toast.error).toHaveBeenCalledWith('No schema loaded');
  });

  it('downloads schema.graphql through a temporary anchor and revokes the URL', () => {
    const create = vi.fn(() => 'blob:fake');
    const revoke = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      expect(this.download).toBe('schema.graphql');
      expect(this.href).toBe('blob:fake');
    });
    downloadSchemaSDL(buildSchema('type Query { a: Int }'));
    expect(create).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith('blob:fake');
    click.mockRestore();
    vi.unstubAllGlobals();
  });
});
