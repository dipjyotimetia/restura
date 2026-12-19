import { describe, expect, it } from 'vitest';
import type { ArazzoDocument, ArazzoStep } from '../document';
import {
  type ArazzoHttpTarget,
  type ArazzoLoadedSource,
  type ArazzoMessageTarget,
  type ArazzoSources,
  applyServerOverride,
  resolveStepTarget,
  splitOperationId,
  unsupportedSourceReason,
} from '../sources';

function arazzo(sourceNames: Array<{ name: string; type?: string }>): ArazzoDocument {
  return {
    arazzo: '1.1.0',
    info: { title: 't', version: '1' },
    sourceDescriptions: sourceNames.map(({ name, type }) => ({
      name,
      url: `./${name}.yaml`,
      ...(type ? { type } : {}),
    })),
    workflows: [],
  };
}

function step(fields: Partial<ArazzoStep>): ArazzoStep {
  return { stepId: 's', ...fields };
}

function openapi(document: unknown, url = './api.yaml'): ArazzoLoadedSource {
  return { type: 'openapi', url, document };
}

function asyncapi(document: unknown, url = './events.yaml'): ArazzoLoadedSource {
  return { type: 'asyncapi', url, document };
}

const API_DOC = { name: 'api', type: 'openapi' };
const EVENTS_DOC = { name: 'events', type: 'asyncapi' };

function resolveOp(operationId: string, sources: ArazzoSources, extra: Partial<ArazzoStep> = {}) {
  return resolveStepTarget(step({ operationId, ...extra }), arazzo([API_DOC, EVENTS_DOC]), sources);
}

function expectTarget(result: ReturnType<typeof resolveStepTarget>) {
  if (!result.ok) throw new Error(`expected ok, got: ${result.message}`);
  return result.target;
}

function expectFail(result: ReturnType<typeof resolveStepTarget>): string {
  if (result.ok) throw new Error('expected a failure');
  return result.message;
}

describe('unsupportedSourceReason', () => {
  it('rejects a non-object document', () => {
    expect(unsupportedSourceReason('openapi', 'text')).toBe(
      'The source description is not an object.'
    );
  });

  it('rejects Swagger 2.0 and non-3.x OpenAPI', () => {
    expect(unsupportedSourceReason('openapi', { swagger: '2.0' })).toMatch(/Swagger 2.0/);
    expect(unsupportedSourceReason('openapi', { openapi: '2.1' })).toMatch(/OpenAPI 3.x/);
    expect(unsupportedSourceReason('openapi', { openapi: 3 })).toMatch(/OpenAPI 3.x/);
    expect(unsupportedSourceReason('openapi', { openapi: '3.1.0' })).toBeUndefined();
  });

  it('infers OpenAPI when the type is omitted', () => {
    expect(unsupportedSourceReason(undefined, { openapi: '3.0.3' })).toBeUndefined();
    expect(unsupportedSourceReason(undefined, { openapi: '2.0' })).toMatch(/OpenAPI 3.x/);
  });

  it('accepts only AsyncAPI 3.x', () => {
    expect(unsupportedSourceReason('asyncapi', { asyncapi: '3.0.0' })).toBeUndefined();
    expect(unsupportedSourceReason('asyncapi', { asyncapi: '2.6.0' })).toMatch(/AsyncAPI 3.x/);
    expect(unsupportedSourceReason('asyncapi', {})).toMatch(/AsyncAPI 3.x/);
  });

  it('names an unknown or missing type', () => {
    expect(unsupportedSourceReason('raml', {})).toBe("Source type 'raml' is not supported.");
    expect(unsupportedSourceReason(undefined, {})).toBe("Source type 'unknown' is not supported.");
  });
});

describe('splitOperationId', () => {
  it('splits a qualified id and leaves a bare id alone', () => {
    expect(splitOperationId('$sourceDescriptions.api.getPet')).toEqual({
      source: 'api',
      id: 'getPet',
    });
    expect(splitOperationId('getPet')).toEqual({ id: 'getPet' });
  });
});

describe('resolveStepTarget: OpenAPI operations', () => {
  const doc = {
    openapi: '3.1.0',
    servers: [
      {
        url: 'https://{region}.example.com/{base}',
        variables: { region: { default: 'eu' }, base: {} },
      },
    ],
    components: {
      parameters: { Trace: { name: 'trace', in: 'header' } },
      requestBodies: { Pet: { content: { 'application/xml': {} } } },
      loop: { $ref: '#/components/loop' },
    },
    paths: {
      '/broken': 'not a path item',
      '/pets/{id}': {
        parameters: [
          { name: 'id', in: 'path' },
          { $ref: '#/components/parameters/Trace' },
          { name: 1 },
        ],
        get: {
          operationId: 'getPet',
          parameters: [{ $ref: 'other.yaml#/Param' }, 'junk', { name: 'q', in: 'query' }],
        },
        put: {
          operationId: 'putPet',
          servers: [{ url: 'https://op.example.com' }],
          requestBody: { $ref: '#/components/requestBodies/Pet' },
        },
        post: { operationId: 'cyclic', requestBody: { $ref: '#/components/loop' } },
      },
    },
  };

  it('resolves server variables, $ref parameters and skips malformed entries', () => {
    const target = expectTarget(resolveOp('getPet', { api: openapi(doc) }));
    expect(target).toEqual({
      kind: 'http',
      source: 'api',
      method: 'GET',
      pathTemplate: '/pets/{id}',
      serverUrl: 'https://eu.example.com/{base}',
      declaredParameters: [
        { name: 'id', in: 'path' },
        { name: 'trace', in: 'header' },
        { name: 'q', in: 'query' },
      ],
    });
  });

  it('prefers operation servers and picks the $ref request body content type', () => {
    const target = expectTarget(resolveOp('putPet', { api: openapi(doc) }));
    expect(target).toMatchObject({
      serverUrl: 'https://op.example.com',
      defaultContentType: 'application/xml',
    });
  });

  it('stops following a cyclic $ref chain', () => {
    const target = expectTarget(resolveOp('cyclic', { api: openapi(doc) }));
    expect(target).not.toHaveProperty('defaultContentType');
  });

  it('resolves a relative server URL against an http(s) source URL', () => {
    const relative = {
      openapi: '3.0.0',
      servers: [{ url: '/v2' }],
      paths: { '/a': { get: { operationId: 'a' } } },
    };
    const remote = expectTarget(
      resolveOp('a', { api: openapi(relative, 'https://specs.example.com/x/api.yaml') })
    );
    expect(remote).toMatchObject({ serverUrl: 'https://specs.example.com/v2' });
    const local = expectTarget(resolveOp('a', { api: openapi(relative, './api.yaml') }));
    expect(local).toMatchObject({ serverUrl: '' });
  });

  it('returns an empty server URL when the relative URL cannot be resolved', () => {
    const bad = {
      openapi: '3.0.0',
      servers: [{ url: '//[bad' }],
      paths: { '/a': { get: { operationId: 'a' } } },
    };
    const target = expectTarget(
      resolveOp('a', { api: openapi(bad, 'https://specs.example.com/') })
    );
    expect(target).toMatchObject({ serverUrl: '' });
  });

  it('returns an empty server URL when no server is declared', () => {
    const none = {
      openapi: '3.0.0',
      servers: 'nope',
      paths: { '/a': { get: { operationId: 'a' } } },
    };
    expect(expectTarget(resolveOp('a', { api: openapi(none) }))).toMatchObject({ serverUrl: '' });
  });

  it('reports a missing operation, including when the source has no paths', () => {
    expect(expectFail(resolveOp('nope', { api: openapi(doc) }))).toBe(
      "Operation 'nope' was not found."
    );
    expect(expectFail(resolveOp('nope', { api: openapi({ openapi: '3.0.0' }) }))).toMatch(
      /was not found/
    );
  });

  it('fails when a qualified source is not loaded, and skips unloaded bare candidates', () => {
    expect(expectFail(resolveOp('$sourceDescriptions.ghost.getPet', {}))).toBe(
      "Source description 'ghost' is not loaded."
    );
    expect(expectTarget(resolveOp('getPet', { api: openapi(doc) }))).toMatchObject({
      source: 'api',
    });
  });

  it('ignores arazzo sources and inherited object keys when searching', () => {
    const document = arazzo([{ name: 'toString' }, { name: 'flows', type: 'arazzo' }, API_DOC]);
    const result = resolveStepTarget(step({ operationId: 'getPet' }), document, {
      api: openapi(doc),
    });
    expect(expectTarget(result)).toMatchObject({ source: 'api' });
  });

  it('refuses an ambiguous operation id', () => {
    const result = resolveOp('getPet', { api: openapi(doc), events: openapi(doc) });
    expect(expectFail(result)).toMatch(/more than one source; use \$sourceDescriptions/);
  });
});

describe('resolveStepTarget: operationPath', () => {
  const doc = { openapi: '3.0.0', paths: { '/a/b': { get: { operationId: 'g' } } } };
  const sources = { api: openapi(doc), events: asyncapi({ asyncapi: '3.0.0' }) };
  const resolvePath = (operationPath: string, s: ArazzoSources = sources) =>
    resolveStepTarget(step({ operationPath }), arazzo([API_DOC]), s);

  it('resolves an escaped pointer to the operation', () => {
    const target = expectTarget(resolvePath('{$sourceDescriptions.api.url}#/paths/~1a~1b/get'));
    expect(target).toMatchObject({ method: 'GET', pathTemplate: '/a/b' });
  });

  it('rejects a malformed expression and an unloaded source', () => {
    expect(expectFail(resolvePath('#/paths/~1a/get'))).toMatch(/must look like/);
    expect(expectFail(resolvePath('{$sourceDescriptions.nope.url}#/paths/x/get'))).toBe(
      "Source description 'nope' is not loaded."
    );
  });

  it('requires #/paths/<path>/<method> in an OpenAPI source', () => {
    const message = 'operationPath must point at #/paths/<path>/<method> in an OpenAPI source.';
    expect(expectFail(resolvePath('{$sourceDescriptions.events.url}#/paths/x/get'))).toBe(message);
    expect(expectFail(resolvePath('{$sourceDescriptions.api.url}#/paths/x'))).toBe(message);
    expect(expectFail(resolvePath('{$sourceDescriptions.api.url}#/components/x/get'))).toBe(
      message
    );
  });

  it('reports a path or method the description does not have', () => {
    expect(expectFail(resolvePath('{$sourceDescriptions.api.url}#/paths/~1zz/get'))).toMatch(
      /was not found/
    );
    expect(expectFail(resolvePath('{$sourceDescriptions.api.url}#/paths/~1a~1b/put'))).toMatch(
      /was not found/
    );
    const pathless = { api: openapi({ openapi: '3.0.0' }) };
    expect(
      expectFail(resolvePath('{$sourceDescriptions.api.url}#/paths/~1a/get', pathless))
    ).toMatch(/was not found/);
  });

  it('fails when the step has no target at all', () => {
    expect(expectFail(resolveStepTarget(step({}), arazzo([]), {}))).toBe(
      'The step has no operationId, operationPath or channelPath.'
    );
  });
});

const ASYNC_DOC = {
  asyncapi: '3.0.0',
  servers: {
    broker: { host: 'broker.example.com:9092', protocol: 'kafka', security: [{ $ref: '#/x' }] },
  },
  channels: {
    orders: {
      address: 'orders',
      messages: {
        plain: { payload: {} },
        placed: { $ref: '#/components/messages/Placed' },
      },
    },
    noAddress: {},
    mqtt: { address: 'a/b', servers: [{ $ref: '#/components/servers/mq' }] },
    sse: { address: 'stream', servers: [{ $ref: '#/components/servers/web' }] },
    inlineServer: { address: 'x', servers: [{ host: 'h:1', protocol: 'KAFKA-SECURE' }] },
    noHost: { address: 'x', servers: [{ protocol: 'kafka' }] },
    amqp: { address: 'x', servers: [{ host: 'h', protocol: 'amqp' }] },
  },
  components: {
    messages: { Placed: { correlationId: { $ref: '#/components/correlationIds/Order' } } },
    correlationIds: { Order: { location: '$message.payload#/orderId' } },
    servers: {
      mq: {
        host: '{env}.mq.example.com:8883',
        protocol: 'secure-mqtt',
        variables: { env: { default: 'prod' } },
      },
      web: { host: 'events.example.com', protocol: 'https', pathname: '/sse' },
    },
  },
  operations: {
    placeOrder: { action: 'send', channel: { $ref: '#/channels/orders' } },
    watchOrders: {
      action: 'receive',
      channel: { $ref: '#/channels/orders' },
      messages: [{ $ref: '#/channels/orders/messages/plain' }],
    },
    noAction: { channel: { $ref: '#/channels/orders' } },
    missingChannel: { action: 'send', channel: { $ref: '#/channels/ghost' } },
    noAddress: { action: 'send', channel: { $ref: '#/channels/noAddress' } },
    mqtt: { action: 'send', channel: { $ref: '#/channels/mqtt' } },
    sseSend: { action: 'send', channel: { $ref: '#/channels/sse' } },
    sseReceive: { action: 'receive', channel: { $ref: '#/channels/sse' } },
    inlineServer: { action: 'send', channel: { $ref: '#/channels/inlineServer' } },
    noHost: { action: 'send', channel: { $ref: '#/channels/noHost' } },
    amqp: { action: 'send', channel: { $ref: '#/channels/amqp' } },
  },
};

describe('resolveStepTarget: AsyncAPI operations', () => {
  const sources = { events: asyncapi(ASYNC_DOC) };
  const op = (id: string, extra: Partial<ArazzoStep> = {}) =>
    resolveOp(`$sourceDescriptions.events.${id}`, sources, extra);

  it('resolves a Kafka send with the first document server and a $ref correlation id', () => {
    expect(expectTarget(op('placeOrder'))).toEqual({
      kind: 'message',
      source: 'events',
      action: 'send',
      protocol: 'kafka',
      serverName: 'broker',
      serverUrl: 'kafka://broker.example.com:9092',
      address: 'orders',
      correlationLocation: '$message.payload#/orderId',
      requiresAuth: true,
    });
  });

  it('uses operation messages over channel messages, and the step action over the operation', () => {
    const target = expectTarget(op('watchOrders', { action: 'send' })) as ArazzoMessageTarget;
    expect(target.action).toBe('send');
    expect(target).not.toHaveProperty('correlationLocation');
  });

  it('resolves channel server $refs, variables and secure MQTT', () => {
    expect(expectTarget(op('mqtt'))).toMatchObject({
      protocol: 'mqtt',
      serverName: 'mq',
      serverUrl: 'mqtts://prod.mq.example.com:8883',
      requiresAuth: false,
    });
  });

  it('builds an https SSE URL with the server pathname and refuses sending to SSE', () => {
    expect(expectTarget(op('sseReceive'))).toMatchObject({
      protocol: 'sse',
      serverUrl: 'https://events.example.com/sse',
    });
    expect(expectFail(op('sseSend'))).toBe('SSE channels can only be received from.');
  });

  it('accepts an inline channel server without a server name', () => {
    const target = expectTarget(op('inlineServer'));
    expect(target).toMatchObject({ serverUrl: 'kafkas://h:1' });
    expect(target).not.toHaveProperty('serverName');
  });

  it('reports each unusable channel or server', () => {
    expect(expectFail(op('noAction'))).toBe(
      "AsyncAPI operation 'noAction' has no send or receive action."
    );
    expect(expectFail(op('missingChannel'))).toBe('The AsyncAPI channel could not be resolved.');
    expect(expectFail(op('noAddress'))).toBe('The AsyncAPI channel has no address.');
    expect(expectFail(op('noHost'))).toBe(
      'The AsyncAPI channel has no server with a host and protocol.'
    );
    expect(expectFail(op('amqp'))).toBe(
      "AsyncAPI protocol 'amqp' is not supported (kafka, mqtt, sse)."
    );
  });

  it('reports a channel with no servers anywhere', () => {
    const bare = {
      asyncapi: '3.0.0',
      operations: { o: { action: 'receive', channel: { address: 'x', messages: 'odd' } } },
    };
    expect(
      expectFail(resolveOp('$sourceDescriptions.events.o', { events: asyncapi(bare) }))
    ).toMatch(/no server with a host/);
  });

  it('treats a missing operations map or operation as not found', () => {
    expect(expectFail(op('ghost'))).toMatch(/was not found/);
    const none = { events: asyncapi({ asyncapi: '3.0.0' }) };
    expect(expectFail(resolveOp('$sourceDescriptions.events.x', none))).toMatch(/was not found/);
  });

  it('maps every broker protocol name to its URL scheme', () => {
    const cases: Array<[string, string]> = [
      ['kafka', 'kafka://h'],
      ['kafka-secure', 'kafkas://h'],
      ['mqtt', 'mqtt://h'],
      ['mqtts', 'mqtts://h'],
      ['secure-mqtt', 'mqtts://h'],
      ['sse', 'http://h'],
      ['http', 'http://h'],
      ['https', 'https://h'],
    ];
    for (const [protocol, url] of cases) {
      const document = {
        asyncapi: '3.0.0',
        servers: { s: { host: 'h', protocol } },
        operations: {
          o: { action: 'receive', channel: { address: 'x', messages: ['not-a-message'] } },
        },
      };
      const target = expectTarget(
        resolveOp('$sourceDescriptions.events.o', { events: asyncapi(document) })
      );
      expect(target).toMatchObject({ serverUrl: url });
      expect(target).not.toHaveProperty('correlationLocation');
    }
  });
});

describe('resolveStepTarget: channelPath', () => {
  const sources = { events: asyncapi(ASYNC_DOC), api: openapi({ openapi: '3.0.0' }) };
  const resolveChannel = (channelPath: string, action?: string, s: ArazzoSources = sources) =>
    resolveStepTarget(
      step({ channelPath, ...(action ? { action } : {}) }),
      arazzo([EVENTS_DOC]),
      s
    );

  it('resolves a channel pointer', () => {
    expect(
      expectTarget(resolveChannel('{$sourceDescriptions.events.url}#/channels/orders', 'receive'))
    ).toMatchObject({
      action: 'receive',
      address: 'orders',
      correlationLocation: '$message.payload#/orderId',
    });
  });

  it('requires an AsyncAPI source, an action and an existing channel', () => {
    expect(expectFail(resolveChannel('{$sourceDescriptions.api.url}#/channels/x', 'send'))).toBe(
      'channelPath must point into an AsyncAPI source.'
    );
    expect(expectFail(resolveChannel('{$sourceDescriptions.events.url}#/channels/orders'))).toBe(
      'A channelPath step needs action: send or receive.'
    );
    expect(
      expectFail(resolveChannel('{$sourceDescriptions.events.url}#/channels/orders', 'publish'))
    ).toMatch(/needs action/);
    expect(
      expectFail(resolveChannel('{$sourceDescriptions.events.url}#/channels/ghost', 'send'))
    ).toMatch(/Channel '.*' was not found/);
  });

  it('passes channel resolution failures through', () => {
    expect(
      expectFail(resolveChannel('{$sourceDescriptions.events.url}#/channels/noAddress', 'send'))
    ).toBe('The AsyncAPI channel has no address.');
  });

  it('reports a description that is not an object even when the pointer resolves', () => {
    const asText = { events: asyncapi(JSON.stringify({ channels: { c: { address: 'x' } } })) };
    expect(
      expectFail(resolveChannel('{$sourceDescriptions.events.url}#/channels/c', 'send', asText))
    ).toBe('The AsyncAPI description is not an object.');
  });
});

describe('applyServerOverride', () => {
  const http: ArazzoHttpTarget = {
    kind: 'http',
    source: 'api',
    method: 'GET',
    pathTemplate: '/',
    serverUrl: 'https://a',
    declaredParameters: [],
  };
  const message: ArazzoMessageTarget = {
    kind: 'message',
    source: 'events',
    action: 'send',
    protocol: 'kafka',
    serverName: 'broker',
    serverUrl: 'kafka://a',
    address: 'x',
    requiresAuth: false,
  };

  it('returns the target unchanged without a matching override', () => {
    expect(applyServerOverride(http, undefined)).toBe(http);
    expect(applyServerOverride(http, { other: 'https://b' })).toBe(http);
  });

  it('applies a source-wide override', () => {
    expect(applyServerOverride(http, { api: 'https://b' }).serverUrl).toBe('https://b');
    expect(applyServerOverride(message, { events: 'kafka://b' }).serverUrl).toBe('kafka://b');
  });

  it('prefers a server-specific override for message targets', () => {
    const overrides = { events: 'kafka://wide', 'events.broker': 'kafka://specific' };
    expect(applyServerOverride(message, overrides).serverUrl).toBe('kafka://specific');
    const unnamed = { ...message, serverName: undefined };
    expect(applyServerOverride(unnamed, overrides).serverUrl).toBe('kafka://wide');
  });
});
