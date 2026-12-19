import { describe, expect, it } from 'vitest';
import type { ArazzoDocument, ArazzoStep, ArazzoWorkflow } from '../document';
import type { ArazzoSources } from '../sources';
import {
  type ArazzoIssue,
  blockingIssues,
  validateArazzoDocument,
  workflowClosure,
} from '../validate';
import { loadSources } from './helpers';

const petSources = loadSources({
  pets: { file: 'pet-coupons.openapi.yaml', type: 'openapi' },
});

const getPet = (stepId: string, extra: Partial<ArazzoStep> = {}): ArazzoStep => ({
  stepId,
  operationId: 'getPetById',
  parameters: [{ name: 'petId', in: 'path', value: 1 }],
  ...extra,
});

function doc(
  workflows: unknown[],
  extra: Partial<ArazzoDocument> = {},
  sourceDescriptions: unknown[] = [{ name: 'pets', url: './pets.yaml', type: 'openapi' }]
): ArazzoDocument {
  return {
    arazzo: '1.1.0',
    info: { title: 't', version: '1' },
    sourceDescriptions,
    workflows,
    ...extra,
  } as ArazzoDocument;
}

const keyOf = (issue: ArazzoIssue) => `${issue.severity}:${issue.code}:${issue.path}`;
const keys = (document: ArazzoDocument, sources?: ArazzoSources) =>
  validateArazzoDocument(document, sources).map(keyOf);

describe('document-level checks', () => {
  it('reports missing info, sources and workflows, and stops there', () => {
    const document = { arazzo: '1.0.1', sourceDescriptions: [], workflows: [] };
    expect(keys(document as unknown as ArazzoDocument)).toEqual([
      'error:invalid-info:/info',
      'error:missing-sources:/sourceDescriptions',
      'error:missing-workflows:/workflows',
    ]);
    expect(keys({ arazzo: '1.1.0', info: {} } as unknown as ArazzoDocument).slice(0, 3)).toEqual([
      'error:invalid-info:/info',
      'error:missing-sources:/sourceDescriptions',
      'error:missing-workflows:/workflows',
    ]);
  });

  it('checks each source description', () => {
    const document = doc([{ workflowId: 'w', steps: [getPet('s')] }], {}, [
      { name: 'pets', url: './pets.yaml', type: 'openapi' },
      { name: 'nourl' },
      null,
      { name: 'pets', url: './again.yaml' },
      { name: 'raml', url: './api.raml', type: 'raml' },
    ]);
    const issues = validateArazzoDocument(document);
    expect(issues.map(keyOf)).toEqual([
      'error:invalid-source:/sourceDescriptions/1',
      'error:invalid-source:/sourceDescriptions/2',
      'error:duplicate-source:/sourceDescriptions/3/name',
      'warning:unsupported-source-type:/sourceDescriptions/4/type',
    ]);
    expect(issues[3]?.message).toBe("Source type 'raml' is not supported.");
  });

  it('reports a null source entry instead of throwing when sources are loaded', () => {
    const document = doc([{ workflowId: 'w', steps: [getPet('s')] }], {}, [
      { name: 'pets', url: './pets.yaml', type: 'openapi' },
      null,
    ]);
    const issues = validateArazzoDocument(document, petSources);
    expect(issues.map(keyOf)).toEqual(['error:invalid-source:/sourceDescriptions/1']);
  });

  it('warns about loaded sources of an unsupported version', () => {
    const document = doc(
      [
        {
          workflowId: 'w',
          steps: [getPet('s', { operationId: '$sourceDescriptions.pets.getPetById' })],
        },
      ],
      {},
      [
        { name: 'pets', url: './pets.yaml', type: 'openapi' },
        { name: 'old', url: './old.yaml', type: 'openapi' },
        { name: 'unloaded', url: './u.yaml', type: 'asyncapi' },
      ]
    );
    const issues = validateArazzoDocument(document, {
      ...petSources,
      old: { type: 'openapi', url: './old.yaml', document: { swagger: '2.0' } },
    });
    expect(issues.map(keyOf)).toEqual(['warning:unsupported-source:/sourceDescriptions/1']);
    expect(issues[0]?.message).toBe('old: Swagger 2.0 descriptions are not supported.');
  });

  it('reports invalid and duplicate workflows and keeps validating the rest', () => {
    const document = doc([
      { steps: [] },
      null,
      { workflowId: 'w', steps: [getPet('s')] },
      { workflowId: 'w', steps: [getPet('s')] },
    ]);
    const issues = validateArazzoDocument(document, petSources);
    expect(issues.map(keyOf)).toEqual([
      'error:invalid-workflow:/workflows/0',
      'error:invalid-workflow:/workflows/1',
      'error:duplicate-workflow:/workflows/3/workflowId',
    ]);
    expect(issues[2]?.workflowId).toBe('w');
  });
});

describe('workflow-level checks', () => {
  it('warns about workflow and step id format', () => {
    expect(keys(doc([{ workflowId: 'bad id', steps: [getPet('bad.step')] }]), petSources)).toEqual([
      'warning:workflow-id-format:/workflows/0/workflowId',
      'warning:step-id-format:/workflows/0/steps/0/stepId',
    ]);
  });

  it('checks workflow dependsOn entries', () => {
    const document = doc([
      {
        workflowId: 'w',
        dependsOn: ['$sourceDescriptions.other.flow', 'missing', 'x'],
        steps: [getPet('s')],
      },
      { workflowId: 'x', steps: [getPet('s')] },
    ]);
    expect(keys(document, petSources)).toEqual([
      'error:unsupported-external-workflow:/workflows/0/dependsOn/0',
      'error:unknown-workflow:/workflows/0/dependsOn/1',
    ]);
  });

  it('requires steps and skips invalid step entries', () => {
    expect(keys(doc([{ workflowId: 'w', steps: 'nope' }]))).toEqual([
      'error:missing-steps:/workflows/0/steps',
    ]);
    expect(keys(doc([{ workflowId: 'w', steps: [] }]))).toEqual([
      'error:missing-steps:/workflows/0/steps',
    ]);
    expect(
      keys(doc([{ workflowId: 'w', steps: [getPet('a'), { operationId: 'x' }, null] }]), petSources)
    ).toEqual([
      'error:invalid-step:/workflows/0/steps/1',
      'error:invalid-step:/workflows/0/steps/2',
    ]);
  });

  it('reports duplicate step ids', () => {
    expect(keys(doc([{ workflowId: 'w', steps: [getPet('a'), getPet('a')] }]), petSources)).toEqual(
      ['error:duplicate-step:/workflows/0/steps/1/stepId']
    );
  });

  it('warns on forward step references unless steps use dependsOn', () => {
    const forward = [
      getPet('a', { parameters: [{ name: 'petId', in: 'path', value: '$steps.b.outputs.id' }] }),
      getPet('b', { outputs: { id: '$response.body#/id' } }),
    ];
    expect(keys(doc([{ workflowId: 'w', steps: forward }]), petSources)).toEqual([
      'warning:forward-step-reference:/workflows/0/steps/0',
    ]);
    const ordered = [
      getPet('a', {
        parameters: [{ name: 'petId', in: 'path', value: '$steps.b.outputs.id' }],
        dependsOn: ['b'],
      }),
      getPet('b', { outputs: { id: '$response.body#/id' } }),
    ];
    expect(keys(doc([{ workflowId: 'w', steps: ordered }]), petSources)).toEqual([]);
  });

  it('reports unknown steps referenced by workflow outputs', () => {
    const document = doc([
      { workflowId: 'w', steps: [getPet('a')], outputs: { id: '$steps.gone.outputs.id' } },
    ]);
    expect(keys(document, petSources)).toEqual(['error:unknown-step:/workflows/0/outputs']);
  });
});

describe('step-level checks', () => {
  const one = (step: ArazzoStep, sources?: ArazzoSources) =>
    keys(
      doc([
        { workflowId: 'w', steps: [step] },
        { workflowId: 'other', steps: [getPet('o')] },
      ]),
      sources
    );

  it('checks source descriptions named by the step target', () => {
    expect(
      one({ stepId: 's', operationId: '$sourceDescriptions.nope.getPetById' }, petSources)
    ).toEqual([
      'error:unknown-source:/workflows/0/steps/0',
      'error:unresolved-operation:/workflows/0/steps/0',
    ]);
    const external = doc(
      [{ workflowId: 'w', steps: [{ stepId: 's', workflowId: '$sourceDescriptions.flows.main' }] }],
      {},
      [
        { name: 'pets', url: './pets.yaml', type: 'openapi' },
        { name: 'flows', url: './flows.arazzo.yaml', type: 'arazzo' },
      ]
    );
    expect(keys(external, petSources)).toEqual([
      'warning:unsupported-source-type:/sourceDescriptions/1/type',
      'error:unsupported-external-workflow:/workflows/0/steps/0',
    ]);
  });

  it('reports a step that calls an unknown workflow', () => {
    expect(one({ stepId: 's', workflowId: 'ghost' })).toEqual([
      'error:unknown-workflow:/workflows/0/steps/0/workflowId',
    ]);
    expect(one({ stepId: 's', workflowId: 'other' })).toEqual([]);
  });

  it('checks action, timeout and dependsOn fields', () => {
    expect(
      one(
        getPet('s', {
          action: 'publish' as never,
          timeout: 0,
          dependsOn: ['$workflows.other.steps.o', 'ghost'],
        })
      )
    ).toEqual([
      'error:invalid-action:/workflows/0/steps/0/action',
      'error:invalid-timeout:/workflows/0/steps/0/timeout',
      'error:unsupported-cross-workflow-dependency:/workflows/0/steps/0/dependsOn/0',
      'error:unknown-step:/workflows/0/steps/0/dependsOn/1',
    ]);
    expect(one(getPet('s', { timeout: 1.5 }))).toEqual([
      'error:invalid-timeout:/workflows/0/steps/0/timeout',
    ]);
    expect(one(getPet('s', { timeout: 500 }))).toEqual([]);
  });

  it('warns about action on an HTTP step', () => {
    expect(one(getPet('s', { action: 'send' }), petSources)).toEqual([
      'warning:action-on-http:/workflows/0/steps/0/action',
    ]);
  });

  it('checks request body shape and replacement targets', () => {
    expect(one(getPet('s', { requestBody: 'raw' as never }))).toEqual([
      'error:invalid-request-body:/workflows/0/steps/0/requestBody',
    ]);
    expect(
      one(
        getPet('s', {
          requestBody: {
            contentType: 'application/xml',
            payload: '<a/>',
            replacements: [
              { target: '/a', value: 1 },
              { target: '/a', targetSelectorType: 'jsonpointer', value: 1 },
              { target: '//a', targetSelectorType: 'xpath', value: 1 },
            ],
          },
        })
      )
    ).toEqual([
      'error:unsupported-replacement-target:/workflows/0/steps/0/requestBody/replacements/0',
      'error:unsupported-replacement-target:/workflows/0/steps/0/requestBody/replacements/2',
    ]);
    expect(
      one(
        getPet('s', {
          requestBody: {
            payload: { a: 1 },
            replacements: [
              { target: '/a', value: { context: '$inputs', selector: '/x', type: 'xpath' } },
            ],
          },
        })
      )
    ).toEqual(['error:unsupported-selector:/workflows/0/steps/0/requestBody/replacements/0/value']);
    expect(
      one(getPet('s', { requestBody: { payload: { a: 1 }, replacements: 'x' as never } }))
    ).toEqual([]);
  });
});

describe('message steps', () => {
  const asyncDoc = (security: unknown[] | undefined, correlated: boolean) => ({
    asyncapi: '3.0.0',
    info: { title: 'a', version: '1' },
    servers: { broker: { host: 'localhost:9092', protocol: 'kafka', security } },
    channels: {
      events: {
        address: 'events',
        messages: {
          Event: correlated ? { correlationId: { location: '$message.header#/id' } } : {},
        },
      },
    },
    operations: {
      onEvent: { action: 'receive', channel: { $ref: '#/channels/events' } },
      sendEvent: { action: 'send', channel: { $ref: '#/channels/events' } },
    },
  });
  const run = (step: ArazzoStep, security: unknown[] | undefined, correlated: boolean) =>
    keys(
      doc([{ workflowId: 'w', steps: [step] }], {}, [
        { name: 'bus', url: './bus.yaml', type: 'asyncapi' },
      ]),
      { bus: { type: 'asyncapi', url: './bus.yaml', document: asyncDoc(security, correlated) } }
    );

  it('warns when the broker declares security', () => {
    expect(run({ stepId: 's', operationId: 'onEvent' }, [{ $ref: '#/x' }], true)).toEqual([
      'warning:broker-login-required:/workflows/0/steps/0',
    ]);
    expect(run({ stepId: 's', operationId: 'onEvent' }, [], true)).toEqual([]);
  });

  it('requires a correlation location for correlated receives', () => {
    expect(
      run({ stepId: 's', operationId: 'onEvent', correlationId: '$inputs.id' }, undefined, false)
    ).toEqual(['error:missing-correlation-location:/workflows/0/steps/0']);
    expect(
      run({ stepId: 's', operationId: 'onEvent', correlationId: '$inputs.id' }, undefined, true)
    ).toEqual([]);
  });

  it('warns about a correlationId on a send step', () => {
    expect(
      run(
        { stepId: 's', operationId: 'sendEvent', action: 'send', correlationId: '$inputs.id' },
        undefined,
        true
      )
    ).toEqual(['warning:correlation-on-send:/workflows/0/steps/0/correlationId']);
  });
});

describe('cycles, closure and blocking issues', () => {
  it('builds the dependency graph past invalid workflows and non-list steps', () => {
    const document = doc([
      null,
      { workflowId: 'a', steps: 'nope', dependsOn: ['b'] },
      { workflowId: 'b', steps: [{ stepId: 'call', workflowId: 'a' }] },
    ]);
    const cycle = validateArazzoDocument(document).filter(
      (issue) => issue.code === 'workflow-cycle'
    );
    expect(cycle).toHaveLength(1);
    expect(cycle[0]?.message).toContain('a -> b -> a');
  });

  it('follows calls and dependencies, ignoring unknown workflows and missing steps', () => {
    const document = doc([
      { workflowId: 'a', dependsOn: ['b', 'ghost'], steps: [{ stepId: 's', workflowId: 'c' }] },
      { workflowId: 'b' } as unknown as ArazzoWorkflow,
      { workflowId: 'c', steps: [getPet('p')] },
      { workflowId: 'd', steps: [getPet('p')] },
    ]);
    expect([...workflowClosure(document, 'a')].sort()).toEqual(['a', 'b', 'c', 'ghost']);
    expect([...workflowClosure(document, 'ghost')]).toEqual(['ghost']);

    const issues = validateArazzoDocument(document, petSources);
    const blockingA = blockingIssues(document, issues, 'a').map((issue) => issue.code);
    expect(blockingA).toContain('missing-steps');
    expect(blockingA).toContain('unknown-workflow');
    expect(blockingIssues(document, issues, 'd')).toEqual([]);
  });
});
