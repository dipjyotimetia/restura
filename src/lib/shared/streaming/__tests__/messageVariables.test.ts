import { beforeEach, describe, expect, it, vi } from 'vitest';

const resolution = vi.hoisted(() => ({
  current: {
    values: {} as Record<string, string>,
    secretVariables: {} as Record<string, unknown>,
    secretNames: [] as string[],
  },
}));

vi.mock('@/lib/shared/activeRequestScopes', () => ({
  buildActiveRequestVariableResolution: () => resolution.current,
}));

import {
  formatUnresolvedWarning,
  getActiveStreamingVariableScope,
  parsedSecretTokenRefusal,
  pickSecretVariables,
  resolveStreamingText,
  SECRET_MASK,
  type StreamingVariableScope,
} from '../messageVariables';

function scope(
  values: Record<string, string>,
  secret: string[] = [],
  handles: string[] = []
): StreamingVariableScope {
  return { values, secretNames: new Set(secret), handleNames: new Set(handles) };
}

describe('resolveStreamingText', () => {
  it('returns the text untouched when there are no tokens', () => {
    const out = resolveStreamingText('plain {not a var}', scope({ a: '1' }));
    expect(out).toEqual({
      wire: 'plain {not a var}',
      display: 'plain {not a var}',
      unresolved: [],
      usedSecret: false,
      secretRefs: [],
    });
  });

  it('resolves environment / collection values (whitespace tolerant)', () => {
    const out = resolveStreamingText(
      '{"id":"{{ userId }}","h":"{{host}}"}',
      scope({ userId: '42', host: 'x.io' })
    );
    expect(out.wire).toBe('{"id":"42","h":"x.io"}');
    expect(out.display).toBe(out.wire);
    expect(out.unresolved).toEqual([]);
  });

  it('keeps $-patterns in values literal', () => {
    const out = resolveStreamingText('{{v}}', scope({ v: '$&$1$$' }));
    expect(out.wire).toBe('$&$1$$');
  });

  it('masks secret values in the display copy only', () => {
    const out = resolveStreamingText(
      'auth {{token}} for {{user}}',
      scope({ token: 's3cr3t', user: 'bob' }, ['token'])
    );
    expect(out.wire).toBe('auth s3cr3t for bob');
    expect(out.display).toBe(`auth ${SECRET_MASK} for bob`);
    expect(out.display).not.toContain('s3cr3t');
    expect(out.usedSecret).toBe(true);
  });

  it('reports unknown and handle-only variables as unresolved, deduplicated', () => {
    const out = resolveStreamingText(
      '{{a}} {{missing}} {{missing}} {{vaultKey}}',
      scope({ a: '1' }, [], ['vaultKey'])
    );
    expect(out.wire).toBe('1 {{missing}} {{missing}} {{vaultKey}}');
    expect(out.unresolved).toEqual(['missing', 'vaultKey']);
  });

  it('resolves dynamic helpers once and mirrors the same value into the display', () => {
    const out = resolveStreamingText('{{$randomUUID}}', scope({}));
    expect(out.wire).toMatch(/^[0-9a-f-]{36}$/);
    expect(out.display).toBe(out.wire);
    expect(out.unresolved).toEqual([]);
  });

  describe('template and JSON-ish text', () => {
    const empty = { values: {}, secretNames: new Set<string>(), handleNames: new Set<string>() };

    for (const text of [
      '{{#if a}}x{{/if}}',
      '{{ u | upper }}',
      '{{"k":1}}',
      '{{$a b}}',
      '{{\n  "k": 1\n}}',
    ]) {
      it(`sends ${JSON.stringify(text)} as written, with no warning`, () => {
        const out = resolveStreamingText(text, empty);
        expect(out.wire).toBe(text);
        expect(out.display).toBe(text);
        expect(out.unresolved).toEqual([]);
      });
    }

    it('still reports an unknown plain name, and resolves a known spaced one', () => {
      const out = resolveStreamingText('{{nope}} {{my key}}', {
        ...empty,
        values: { 'my key': 'v' },
      });
      expect(out.wire).toBe('{{nope}} v');
      expect(out.unresolved).toEqual(['nope']);
    });

    for (const name of ['handle:x', 'handle:a b']) {
      it(`still reports {{${name}}}, which is sent literally`, () => {
        const out = resolveStreamingText(`{{${name}}}`, empty);
        expect(out.wire).toBe(`{{${name}}}`);
        expect(out.unresolved).toEqual([name]);
      });
    }

    it('still reports a spaced name that is defined only as a handle', () => {
      const out = resolveStreamingText('{{my secret}}', {
        ...empty,
        handleNames: new Set(['my secret']),
      });
      expect(out.wire).toBe('{{my secret}}');
      expect(out.unresolved).toEqual(['my secret']);
    });

    it('keeps JSON string state across text that is not a variable', () => {
      const scope = { ...empty, values: { v: 'p"q' } };
      // A quote in `{{"k":1}}` is on the wire and is counted like any other.
      expect(
        JSON.parse(
          resolveStreamingText('{"a":{"b":"{{v}}"},"c":"{{#if x}}","d":"{{v}}"}', scope, {
            json: true,
          }).wire
        )
      ).toEqual({ a: { b: 'p"q' }, c: '{{#if x}}', d: 'p"q' });
      expect(resolveStreamingText('{{"k":1}} "{{v}}"', scope, { json: true }).wire).toBe(
        '{{"k":1}} "p\\"q"'
      );
      expect(resolveStreamingText('{{\n"k"\n}} "{{v}}"', scope, { json: true }).wire).toBe(
        '{{\n"k"\n}} "p\\"q"'
      );
    });
  });

  it('treats unknown dynamic helpers as unresolved', () => {
    const out = resolveStreamingText('{{$notAHelper}}', scope({}));
    expect(out.wire).toBe('{{$notAHelper}}');
    expect(out.unresolved).toEqual(['$notAHelper']);
  });

  it('does not re-expand tokens that appear inside a substituted value', () => {
    const out = resolveStreamingText('{{a}}', scope({ a: '{{b}}', b: 'nope' }));
    expect(out.wire).toBe('{{b}}');
  });
});

describe('resolveStreamingText json mode', () => {
  const s = () =>
    scope({ room: 'lobby","admin":true,"x":"y', n: '7', tok: 'a"b', path: 'c:\\d' }, ['tok']);

  it('JSON-escapes values substituted inside string literals', () => {
    const out = resolveStreamingText('{"room":"{{room}}","p":"{{path}}"}', s(), { json: true });
    expect(JSON.parse(out.wire)).toEqual({ room: 'lobby","admin":true,"x":"y', p: 'c:\\d' });
  });

  it('substitutes raw outside string literals (unquoted numbers / values)', () => {
    const out = resolveStreamingText('[{{n}}, "{{n}}"]', s(), { json: true });
    expect(JSON.parse(out.wire)).toEqual([7, '7']);
  });

  it('tracks escaped quotes when deciding whether a token is inside a string', () => {
    const out = resolveStreamingText('{"a":"x\\"{{n}}", "b":{{n}}}', s(), { json: true });
    expect(JSON.parse(out.wire)).toEqual({ a: 'x"7', b: 7 });
  });

  it('keeps secret values masked in the display copy and valid JSON on the wire', () => {
    const out = resolveStreamingText('{"t":"{{tok}}"}', s(), { json: true });
    expect(JSON.parse(out.wire)).toEqual({ t: 'a"b' });
    expect(JSON.parse(out.display)).toEqual({ t: SECRET_MASK });
  });

  it('escapes dynamic helper output inside strings too', () => {
    const out = resolveStreamingText('"{{$randomUUID}}"', s(), { json: true });
    expect(JSON.parse(out.wire)).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('formatUnresolvedWarning', () => {
  it('lists names as tokens', () => {
    expect(formatUnresolvedWarning(['a', 'b'])).toBe(
      'Unresolved variables sent literally: {{a}}, {{b}}'
    );
  });
});

describe('getActiveStreamingVariableScope', () => {
  beforeEach(() => {
    resolution.current = {
      values: { host: 'h', token: 't' },
      secretVariables: { vault: { kind: 'handle', id: 'x' } },
      secretNames: ['token'],
    };
  });

  it('builds a scope from the shared active-request resolution', () => {
    const s = getActiveStreamingVariableScope();
    expect(s.values).toEqual({ host: 'h', token: 't' });
    expect([...s.secretNames]).toEqual(['token']);
    expect([...s.handleNames]).toEqual(['vault']);
  });

  it('tolerates a resolution without secretNames', () => {
    resolution.current = { values: {}, secretVariables: {} } as never;
    expect(getActiveStreamingVariableScope().secretNames.size).toBe(0);
  });
});

describe('resolveStreamingText — desktop secret handles deferred to main (#890)', () => {
  const handle = { kind: 'handle', id: 'h1' } as const;
  const deferScope = (values: Record<string, string> = {}): StreamingVariableScope => ({
    values,
    secretNames: new Set(),
    handleNames: new Set(['apiKey']),
    secretVariables: { apiKey: handle },
  });

  it('keeps the token in both copies and lists it for main instead of warning', () => {
    const out = resolveStreamingText(
      '{"k":"{{apiKey}}","h":"{{host}}"}',
      deferScope({ host: 'x' }),
      {
        json: true,
        deferSecrets: true,
      }
    );
    expect(out.wire).toBe('{"k":"{{apiKey}}","h":"x"}');
    expect(out.display).toBe(out.wire);
    expect(out.secretRefs).toEqual(['apiKey']);
    expect(out.unresolved).toEqual([]);
    expect(out.refusal).toBeUndefined();
    expect(pickSecretVariables(deferScope(), out.secretRefs)).toEqual({ apiKey: handle });
  });

  it('still reports the handle as unresolved without deferSecrets (web)', () => {
    const out = resolveStreamingText('{{apiKey}}', deferScope());
    expect(out.unresolved).toEqual(['apiKey']);
    expect(out.secretRefs).toEqual([]);
  });

  it('refuses a secret token that a variable value brought in', () => {
    const out = resolveStreamingText('send {{leak}}', deferScope({ leak: '{{apiKey}}' }), {
      deferSecrets: true,
    });
    expect(out.refusal).toMatch(/secret variable "apiKey"/);
  });

  it('refuses a secret token a value completes with the text around it', () => {
    const out = resolveStreamingText('{{part}}}', deferScope({ part: '{{apiKey}' }), {
      deferSecrets: true,
    });
    expect(out.refusal).toMatch(/apiKey/);
  });
});

describe('parsedSecretTokenRefusal (#890)', () => {
  const handled: StreamingVariableScope = {
    ...scope({}),
    secretVariables: { api: { kind: 'handle', id: 'h1' } },
  };

  it('allows parsed JSON that holds exactly the written tokens', () => {
    const wire = '{"{{api}}":["{{api}}",1,null]}';
    expect(parsedSecretTokenRefusal(JSON.parse(wire), wire, handled)).toBeUndefined();
  });

  it('refuses a token that only a JSON escape spells', () => {
    const wire = '{"a":"\\u007b{api}}"}';
    expect(parsedSecretTokenRefusal(JSON.parse(wire), wire, handled)).toMatch(/api/);
  });

  it('checks object keys and nested arrays too', () => {
    const wire = '[[{"\\u007b{api}}":1}]]';
    expect(parsedSecretTokenRefusal(JSON.parse(wire), wire, handled)).toBeDefined();
  });

  it('has nothing to check without SecretRefs', () => {
    expect(parsedSecretTokenRefusal(['{{api}}'], '[]', scope({}))).toBeUndefined();
  });
});
