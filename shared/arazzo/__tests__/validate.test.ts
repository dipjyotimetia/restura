import { describe, expect, it } from 'vitest';
import type { ArazzoDocument, ArazzoStep } from '../document';
import { roundedInteger } from '../rounded-numbers';
import { blockingIssues, validateArazzoDocument } from '../validate';
import { loadFixture, loadSources, petCouponsRunnable } from './helpers';

const petSources = loadSources({
  'pet-coupons': { file: 'pet-coupons.openapi.yaml', type: 'openapi' },
});

function docWith(step: Partial<ArazzoStep>, extra: Partial<ArazzoDocument> = {}): ArazzoDocument {
  return {
    arazzo: '1.1.0',
    info: { title: 't', version: '1' },
    sourceDescriptions: [
      { name: 'pet-coupons', url: './pet-coupons.openapi.yaml', type: 'openapi' },
    ],
    workflows: [
      {
        workflowId: 'flow',
        steps: [
          {
            stepId: 'one',
            operationId: 'getPetById',
            parameters: [{ name: 'petId', in: 'path', value: 1 }],
            ...step,
          } as ArazzoStep,
        ],
      },
      {
        workflowId: 'other',
        steps: [
          {
            stepId: 'ok',
            operationId: 'getPetById',
            parameters: [{ name: 'petId', in: 'path', value: 1 }],
          },
        ],
      },
    ],
    ...extra,
  };
}

function codes(document: ArazzoDocument) {
  return validateArazzoDocument(document, petSources).map(
    (issue) => `${issue.severity}:${issue.code}:${issue.workflowId ?? ''}`
  );
}

describe('Arazzo validation', () => {
  it('names the first number that lost digits when the file was read', () => {
    const shared = { ok: 9007199254740991, half: 0.5 };
    expect(roundedInteger({ a: shared, b: [shared, null], 'x/~y': [1, 2 ** 53] })).toBe(
      '/x~1~0y/1'
    );
    expect(roundedInteger({ a: shared, b: 'text' })).toBeUndefined();
    expect(validateArazzoDocument(docWith({ requestBody: { payload: 1e20 } }))).toContainEqual(
      expect.objectContaining({
        severity: 'warning',
        code: 'rounded-number',
        path: '/workflows/0/steps/0/requestBody/payload',
      })
    );
  });

  it('accepts the pet-coupons and login examples, reporting the upstream parameter-name mismatch', () => {
    const issues = validateArazzoDocument(loadFixture('pet-coupons.arazzo.yaml'), petSources);
    expect(issues.filter((issue) => issue.severity === 'error')).toEqual([
      expect.objectContaining({
        code: 'missing-path-parameter',
        workflowId: 'apply-coupon',
        path: '/workflows/0/steps/1/parameters',
      }),
    ]);
    expect(
      validateArazzoDocument(petCouponsRunnable(), petSources).filter(
        (issue) => issue.severity === 'error'
      )
    ).toEqual([]);
    const login = validateArazzoDocument(loadFixture('LoginAndRetrievePets.arazzo.yaml'), {
      petStoreDescription: {
        type: 'openapi',
        url: 'x',
        document: loadSources({ p: { file: 'petstore-login.openapi.yaml', type: 'openapi' } }).p
          ?.document,
      },
    });
    expect(login.filter((issue) => issue.severity === 'error')).toEqual([]);
  });

  it('accepts the 1.1 async example', () => {
    const issues = validateArazzoDocument(
      loadFixture('async-order.arazzo.yaml'),
      loadSources({ asyncOrderApi: { file: 'async-order.asyncapi.yaml', type: 'asyncapi' } })
    );
    expect(issues).toEqual([]);
  });

  it('imports BNPL with warnings for JSONPath function extensions, and no errors', () => {
    const issues = validateArazzoDocument(
      loadFixture('bnpl-arazzo.yaml'),
      loadSources({ BnplApi: { file: 'bnpl-openapi.yaml', type: 'openapi' } })
    );
    expect(issues.filter((issue) => issue.severity === 'error')).toEqual([]);
    expect(
      issues.filter((issue) => issue.code === 'unsupported-jsonpath-function').length
    ).toBeGreaterThan(0);
    for (const issue of issues) expect(issue.path).toMatch(/^\/workflows\/\d+\/steps\/\d+\//);
  });

  it.each<[string, Partial<ArazzoStep>, string]>([
    [
      'querystring parameters',
      { parameters: [{ name: 'q', in: 'querystring', value: 'a=1' }] },
      'unsupported-querystring',
    ],
    [
      'XPath criteria',
      { successCriteria: [{ context: '$response.body', condition: '/a', type: 'xpath' }] },
      'unsupported-xpath',
    ],
    [
      'multipart bodies',
      { requestBody: { contentType: 'multipart/form-data', payload: {} } },
      'unsupported-multipart',
    ],
    [
      'JSONPath replacement targets',
      {
        requestBody: {
          contentType: 'application/json',
          payload: {},
          replacements: [{ target: '$.a', targetSelectorType: 'jsonpath', value: 1 }],
        },
      },
      'unsupported-replacement-target',
    ],
    [
      'XPath selectors',
      { outputs: { id: { context: '$response.body', selector: '/a', type: 'xpath' } } },
      'unsupported-selector',
    ],
    [
      'goto a workflow',
      { onSuccess: [{ name: 'g', type: 'goto', workflowId: 'other' }] },
      'unsupported-action-workflow',
    ],
    [
      'retry with a target step',
      { onFailure: [{ name: 'r', type: 'retry', stepId: 'one' }] },
      'unsupported-retry-target',
    ],
    [
      'cross-workflow step dependencies',
      { dependsOn: ['$workflows.other.steps.ok'] },
      'unsupported-cross-workflow-dependency',
    ],
    ['unknown operations', { operationId: 'nope' }, 'unresolved-operation'],
    ['two targets', { workflowId: 'other' }, 'invalid-step-target'],
    [
      'bad simple conditions',
      { successCriteria: [{ condition: '$statusCode ==' }] },
      'invalid-condition',
    ],
    [
      'catastrophic regexes',
      { successCriteria: [{ context: '$statusCode', condition: '(a+)+', type: 'regex' }] },
      'invalid-regex',
    ],
    [
      'unknown goto steps',
      { onSuccess: [{ name: 'g', type: 'goto', stepId: 'nowhere' }] },
      'unknown-step',
    ],
    ['unknown $steps references', { outputs: { x: '$steps.ghost.outputs.y' } }, 'unknown-step'],
    [
      'unresolved reusable parameters',
      { parameters: [{ reference: '$components.parameters.none' }] },
      'unresolved-reference',
    ],
  ])('reports %s as an error scoped to the workflow', (_label, step, code) => {
    const issues = validateArazzoDocument(docWith(step), petSources);
    const match = issues.find((issue) => issue.code === code);
    expect(match).toMatchObject({ severity: 'error', workflowId: 'flow' });
    expect(match?.path).toMatch(/^\/workflows\/0/);
    expect(issues.filter((issue) => issue.workflowId === 'other')).toEqual([]);
  });

  it('blocks a workflow that calls a broken workflow, but not unrelated ones', () => {
    const document = docWith({ parameters: [{ name: 'q', in: 'querystring', value: 'a' }] });
    document.workflows.push({
      workflowId: 'caller',
      steps: [{ stepId: 'call', workflowId: 'flow' }],
    });
    const issues = validateArazzoDocument(document, petSources);
    expect(blockingIssues(document, issues, 'caller').map((issue) => issue.workflowId)).toContain(
      'flow'
    );
    expect(blockingIssues(document, issues, 'other')).toHaveLength(0);
  });

  it('reports unsupported versions, arazzo sources and dependency cycles', () => {
    const document = docWith({}, { arazzo: '2.0.0' });
    document.sourceDescriptions.push({ name: 'lib', url: './lib.arazzo.yaml', type: 'arazzo' });
    document.workflows[1] = {
      workflowId: 'other',
      dependsOn: ['other'],
      steps: [
        {
          stepId: 'ok',
          operationId: 'getPetById',
          parameters: [{ name: 'petId', in: 'path', value: 1 }],
        },
      ],
    };
    const found = codes(document);
    expect(found).toContain('error:unsupported-version:');
    expect(found).toContain('warning:unsupported-source-type:');
    expect(found).toContain('error:workflow-cycle:other');
  });

  it('reports ambiguous bare operationIds across sources', () => {
    const document = docWith({});
    document.sourceDescriptions.push({ name: 'copy', url: './copy.yaml', type: 'openapi' });
    const issues = validateArazzoDocument(document, {
      ...petSources,
      copy: petSources['pet-coupons'] as never,
    });
    expect(issues.find((issue) => issue.code === 'unresolved-operation')?.message).toMatch(
      /more than one source/
    );
  });
});

describe('Arazzo validation: malformed dependsOn', () => {
  it('reports a non-list or non-string dependsOn instead of throwing', () => {
    const stepLevel = validateArazzoDocument(
      docWith({ dependsOn: 'x' as unknown as string[] })
    ).map((issue) => issue.code);
    expect(stepLevel).toContain('invalid-depends-on');
    const document = docWith({});
    (document.workflows[0] as { dependsOn?: unknown }).dependsOn = [1];
    const issues = validateArazzoDocument(document);
    expect(issues.find((issue) => issue.code === 'invalid-depends-on')).toMatchObject({
      severity: 'error',
      path: '/workflows/0/dependsOn/0',
    });
    expect(blockingIssues(document, issues, 'flow').length).toBeGreaterThan(0);
  });
});
