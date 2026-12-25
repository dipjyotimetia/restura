import { describe, expect, it } from 'vitest';
import type { ArazzoDocument, ArazzoStep, ArazzoWorkflow } from '../document';
import type { ArazzoHttpTarget } from '../sources';
import {
  checkDeclaredParameters,
  checkSelectorValues,
  validateActions,
  validateCriteria,
  validateOutputs,
  validateParameters,
} from '../validate-objects';

interface Issue {
  level: 'error' | 'warning';
  code: string;
  at: string;
  message: string;
}

function collect() {
  const issues: Issue[] = [];
  return {
    issues,
    codes: () => issues.map((issue) => `${issue.level}:${issue.code}:${issue.at}`),
    err: (code: string, at: string, message: string) =>
      issues.push({ level: 'error', code, at, message }),
    warn: (code: string, at: string, message: string) =>
      issues.push({ level: 'warning', code, at, message }),
  };
}

const document: ArazzoDocument = {
  arazzo: '1.1.0',
  info: { title: 't', version: '1' },
  sourceDescriptions: [{ name: 'api', url: './api.yaml', type: 'openapi' }],
  workflows: [],
  components: {
    parameters: { apiKey: { name: 'X-Key', in: 'header', value: 'k' } },
    successActions: { done: { name: 'done', type: 'end' } },
    failureActions: { again: { name: 'again', type: 'retry', retryAfter: 1 } },
  },
};

describe('checkDeclaredParameters', () => {
  const target: ArazzoHttpTarget = {
    kind: 'http',
    source: 'api',
    method: 'GET',
    pathTemplate: '/pets/{petId}/owners/{ownerId}',
    serverUrl: '',
    declaredParameters: [
      { name: 'X-Key', in: 'header' },
      { name: 'petId', in: 'path' },
      { name: 'Limit', in: 'query' },
    ],
  };

  it('matches headers case-insensitively and other locations exactly', () => {
    const workflow = {
      workflowId: 'w',
      steps: [],
      parameters: [{ name: 'x-key', in: 'header', value: 'k' }],
    } as ArazzoWorkflow;
    const step = {
      stepId: 's',
      parameters: [
        { name: 'petId', in: 'path', value: 1 },
        { name: 'limit', in: 'query', value: 5 },
        { name: 'free', value: 'no location' },
        { name: 'raw', in: 'querystring', value: 'a=b' },
      ],
    } as ArazzoStep;
    const c = collect();
    checkDeclaredParameters(document, workflow, step, target, '/s', c.err, c.warn);
    expect(c.codes()).toEqual([
      'warning:undeclared-parameter:/s/parameters',
      'error:missing-path-parameter:/s/parameters',
    ]);
    expect(c.issues[0]?.message).toContain("'limit' (in: query)");
    expect(c.issues[1]?.message).toContain("'ownerId'");
  });
});

describe('validateParameters', () => {
  it('ignores an absent list and rejects a non-list', () => {
    const c = collect();
    validateParameters(document, undefined, '/p', c.err, c.warn);
    validateParameters(document, 'nope' as never, '/p', c.err, c.warn);
    expect(c.codes()).toEqual(['error:invalid-parameters:/p']);
  });

  it('reports unresolved references, including null entries', () => {
    const c = collect();
    validateParameters(
      document,
      [{ reference: '$components.parameters.missing' }, null as never],
      '/p',
      c.err,
      c.warn
    );
    expect(c.issues.map((issue) => issue.message)).toEqual([
      "Reference '$components.parameters.missing' does not resolve to a component parameter.",
      "Reference '' does not resolve to a component parameter.",
    ]);
  });

  it('checks names, locations and duplicates', () => {
    const c = collect();
    validateParameters(
      document,
      [
        { in: 'query', value: 1 } as never,
        { name: 'a', in: 'body' as never, value: 1 },
        { name: 'q', in: 'querystring', value: 'x' },
        { name: 'b', value: 1 },
        { name: 'b', value: 2 },
        { name: 'c', in: 'query', value: 1 },
        { name: 'c', in: 'header', value: 1 },
        { reference: '$components.parameters.apiKey', value: 'override' },
      ],
      '/p',
      c.err,
      c.warn
    );
    expect(c.codes()).toEqual([
      'error:invalid-parameter:/p/0',
      'error:invalid-parameter-location:/p/1/in',
      'error:unsupported-querystring:/p/2/in',
      'error:duplicate-parameter:/p/4',
    ]);
  });

  it('ignores the location when checking workflow parameters for duplicates', () => {
    const c = collect();
    validateParameters(
      document,
      [
        { name: 'c', in: 'query', value: 1 },
        { name: 'c', in: 'header', value: 1 },
      ],
      '/w',
      c.err,
      c.warn,
      true
    );
    expect(c.codes()).toEqual(['error:duplicate-parameter:/w/1']);
  });

  it('checks selector objects in parameter values', () => {
    const c = collect();
    validateParameters(
      document,
      [
        {
          name: 'a',
          in: 'query',
          value: { context: '$response.body', selector: '/x', type: 'xpath' },
        },
      ],
      '/p',
      c.err,
      c.warn
    );
    expect(c.codes()).toEqual(['error:unsupported-selector:/p/0/value']);
  });
});

describe('checkSelectorValues', () => {
  it('walks arrays and maps and names an unknown type', () => {
    const c = collect();
    checkSelectorValues(
      {
        list: [{ context: '$response.body', selector: '/a', type: { version: 'x' } }],
        ok: { context: '$response.body', selector: '$.a', type: 'jsonpath' },
        ptr: { context: '$response.body', selector: '/a', type: { type: 'jsonpointer' } },
        count: { context: '$response.body', selector: '$.a.length', type: 'jsonpath' },
      },
      '/v',
      c.err,
      c.warn
    );
    expect(c.codes()).toEqual([
      'error:unsupported-selector:/v/list/0',
      'warning:nonstandard-jsonpath:/v/count/selector',
    ]);
    expect(c.issues[0]?.message).toBe(
      "Selector type 'unknown' is not supported (jsonpath, jsonpointer)."
    );
  });

  it('stops descending past the depth limit', () => {
    let deep: unknown = { context: '$response.body', selector: '/a', type: 'xpath' };
    for (let i = 0; i < 40; i += 1) deep = [deep];
    const c = collect();
    checkSelectorValues(deep, '/v', c.err, c.warn);
    expect(c.issues).toEqual([]);
    let shallow: unknown = { context: '$response.body', selector: '/a', type: 'xpath' };
    for (let i = 0; i < 5; i += 1) shallow = [shallow];
    checkSelectorValues(shallow, '/v', c.err, c.warn);
    expect(c.codes()).toEqual(['error:unsupported-selector:/v/0/0/0/0/0']);
  });
});

describe('validateCriteria', () => {
  it('ignores an absent list and rejects a non-list or invalid entries', () => {
    const c = collect();
    validateCriteria(undefined, '/c', c.err, c.warn);
    validateCriteria({} as never, '/c', c.err, c.warn);
    validateCriteria([null as never, { condition: 5 } as never], '/d', c.err, c.warn);
    expect(c.codes()).toEqual([
      'error:invalid-criteria:/c',
      'error:invalid-criterion:/d/0',
      'error:invalid-criterion:/d/1',
    ]);
  });

  it('checks each criterion type', () => {
    const c = collect();
    validateCriteria(
      [
        { condition: '$statusCode == 200' },
        { condition: '$statusCode ==' },
        { condition: '^a', type: 'regex' },
        { context: '$response.body', condition: '^{$inputs.prefix}+', type: 'regex' },
        { context: '$response.body', condition: ['(a', '+)+'].join(''), type: 'regex' },
        { context: '$response.body', condition: '$.items[0]', type: 'jsonpath' },
        { context: '$response.body', condition: '$[?count(@.a) > 1]', type: 'jsonpath' },
        { context: '$response.body', condition: '/a', type: 'xpath' },
        { context: '$response.body', condition: 'x', type: 'cel' as never },
        { context: '$response.body', condition: '$.items[?@.id == 2]', type: 'jsonpath' },
        { context: '$response.body', condition: '$[(@.length-1)]', type: 'jsonpath' },
        { context: '$response.body', condition: '$.{$inputs.key}', type: 'jsonpath' },
        { context: '$response.body', condition: '$.items[?(@.id == 2)]', type: 'jsonpath' },
      ],
      '/c',
      c.err,
      c.warn
    );
    expect(c.codes()).toEqual([
      'error:invalid-condition:/c/1/condition',
      'error:missing-criterion-context:/c/2',
      'error:invalid-regex:/c/4/condition',
      'warning:unsupported-jsonpath-function:/c/6/condition',
      'error:unsupported-xpath:/c/7',
      'error:unsupported-criterion-type:/c/8',
      'warning:nonstandard-jsonpath:/c/10/condition',
      'warning:nonstandard-jsonpath:/c/12/condition',
    ]);
    expect(c.issues[0]?.message).toBe(
      "Condition '$statusCode ==' does not parse: Condition ends unexpectedly."
    );
  });
});

describe('validateActions', () => {
  const stepIds = new Set(['a', 'b']);

  it('ignores an absent list and rejects a non-list', () => {
    const c = collect();
    validateActions(document, undefined, '/x', 'successActions', stepIds, c.err, c.warn);
    validateActions(document, {} as never, '/x', 'successActions', stepIds, c.err, c.warn);
    expect(c.codes()).toEqual(['error:invalid-actions:/x']);
  });

  it('resolves component actions and reports unresolved ones', () => {
    const c = collect();
    validateActions(
      document,
      [
        { reference: '$components.successActions.done' },
        { reference: '$components.successActions.missing' },
        null as never,
      ],
      '/x',
      'successActions',
      stepIds,
      c.err,
      c.warn
    );
    expect(c.issues.map((issue) => issue.message)).toEqual([
      "Reference '$components.successActions.missing' does not resolve to a component action.",
      "Reference '' does not resolve to a component action.",
    ]);
  });

  it('checks types, targets and retry settings', () => {
    const c = collect();
    validateActions(
      document,
      [
        { name: 'r', type: 'retry' },
        { name: 'g', type: 'goto' },
        { name: 'w', type: 'goto', workflowId: 'other' },
        { name: 'u', type: 'goto', stepId: 'zzz' },
        { name: 'ok', type: 'goto', stepId: 'b' },
      ],
      '/s',
      'successActions',
      stepIds,
      c.err,
      c.warn
    );
    expect(c.codes()).toEqual([
      'error:invalid-action-type:/s/0/type',
      'error:invalid-goto:/s/1',
      'error:unsupported-action-workflow:/s/2',
      'error:unknown-step:/s/3/stepId',
    ]);
  });

  it('validates failure action retry fields and nested criteria', () => {
    const c = collect();
    validateActions(
      document,
      [
        { reference: '$components.failureActions.again' },
        { name: 'r1', type: 'retry', stepId: 'a' },
        { name: 'r2', type: 'retry', retryAfter: -1, retryLimit: 1.5 },
        { name: 'r3', type: 'retry', retryAfter: '5' as never, retryLimit: -1 },
        { name: 'r4', type: 'retry', retryAfter: 0, retryLimit: 0 },
        { name: 'e', type: 'end', criteria: [{ condition: '(' }] },
      ],
      '/f',
      'failureActions',
      stepIds,
      c.err,
      c.warn
    );
    expect(c.codes()).toEqual([
      'error:unsupported-retry-target:/f/1',
      'error:invalid-retry-after:/f/2/retryAfter',
      'error:invalid-retry-limit:/f/2/retryLimit',
      'error:invalid-retry-after:/f/3/retryAfter',
      'error:invalid-retry-limit:/f/3/retryLimit',
      'error:invalid-condition:/f/5/criteria/0/condition',
    ]);
  });
});

describe('validateOutputs', () => {
  it('ignores absent outputs and rejects a non-map', () => {
    const c = collect();
    validateOutputs(undefined, '/o', c.err, c.warn);
    validateOutputs(['a'] as never, '/o', c.err, c.warn);
    expect(c.codes()).toEqual(['error:invalid-outputs:/o']);
  });

  it('checks output names and selector values', () => {
    const c = collect();
    validateOutputs(
      {
        'good.name-1_x': '$response.body',
        'bad name': '$statusCode',
        sel: { context: '$response.body', selector: '/a', type: 'xpath' },
      },
      '/o',
      c.err,
      c.warn
    );
    expect(c.codes()).toEqual([
      'error:invalid-output-name:/o/bad name',
      'error:unsupported-selector:/o/sel',
    ]);
  });
});
