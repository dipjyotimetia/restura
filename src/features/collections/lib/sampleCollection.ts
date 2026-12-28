import { v4 as uuidv4 } from 'uuid';
import { ECHO_GRAPHQL_QUERY, ECHO_URLS } from '@/lib/shared/echo-defaults';
import type {
  Collection,
  CollectionItem,
  CollectionRequest,
  Environment,
  HttpRequest,
  KeyValue,
} from '@/types';

export const SAMPLE_COLLECTION_NAME = 'Restura Echo (sample)';
export const SAMPLE_ENVIRONMENT_NAME = 'Echo server (sample)';

const row = (key: string, value: string): KeyValue => ({
  id: uuidv4(),
  key,
  value,
  enabled: true,
});

const item = (request: CollectionRequest): CollectionItem => ({
  id: uuidv4(),
  name: request.name,
  type: 'request',
  request,
});

const folder = (name: string, items: CollectionItem[]): CollectionItem => ({
  id: uuidv4(),
  name,
  type: 'folder',
  items,
});

const http = (
  name: string,
  method: string,
  rest: Partial<Omit<HttpRequest, 'id' | 'type' | 'name' | 'method'>> = {}
): CollectionItem =>
  item({
    id: uuidv4(),
    name,
    type: 'http',
    method,
    url: '{{echoUrl}}',
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
    ...rest,
  });

const JSON_HEADER = () => row('Content-Type', 'application/json');

/** The server sends back what it received, so a test can check what went out. */
const echoesBody = (
  method: string,
  field: string,
  value: string
) => `const echo = rs.response.json();

rs.test('the server received a ${method}', () => {
  rs.expect(echo.method).to.equal('${method}');
});

rs.test('the server received the body', () => {
  rs.expect(JSON.parse(echo.body).${field}).to.equal('${value}');
});`;

const httpItems = (): CollectionItem[] => [
  http('Echo a GET', 'GET', {
    params: [row('hello', 'world')],
    // {{lastEcho}} in "Echo a JSON POST" is this value.
    responseVariables: [
      {
        id: uuidv4(),
        name: 'lastEcho',
        expression: 'res.body.timestamp',
        scope: 'runtime',
        enabled: true,
      },
    ],
    testScript: `rs.test('responds 200', () => {
  rs.response.to.have.status(200);
});

rs.test('the query came back', () => {
  rs.expect(rs.response.json().query.hello).to.equal('world');
});`,
  }),
  http('Echo a JSON POST', 'POST', {
    headers: [JSON_HEADER()],
    body: {
      type: 'json',
      raw: '{\n  "greeting": "{{greeting}}",\n  "orderId": "{{orderId}}",\n  "lastEcho": "{{lastEcho}}"\n}',
    },
    preRequestScript: `// Runs before the request is sent.
const orderId = require('uuid').v4();
rs.variables.set('orderId', orderId);

// Sign the order id, as many APIs ask for.
const signature = require('crypto-js').HmacSHA256(orderId, 'demo-key').toString();
rs.request.headers.upsert({ key: 'X-Signature', value: signature });

console.log('Sending order', orderId);`,
    testScript: `// Runs after the response arrives.
const echo = rs.response.json();
const sent = JSON.parse(echo.body);

rs.test('responds 200', () => {
  rs.response.to.have.status(200);
});

rs.test('the greeting came from the environment', () => {
  rs.expect(sent.greeting).to.equal(rs.environment.get('greeting'));
});

rs.test('the pre-request script set the order id', () => {
  rs.expect(sent.orderId).to.equal(rs.variables.get('orderId'));
});

rs.test('the pre-request script added the signature', () => {
  rs.expect(echo.headers['x-signature']).to.have.length(64);
});`,
  }),
  http('Echo a PUT', 'PUT', {
    headers: [JSON_HEADER()],
    body: { type: 'json', raw: '{\n  "name": "{{userName}}",\n  "role": "engineer"\n}' },
    testScript: echoesBody('PUT', 'role', 'engineer'),
  }),
  http('Echo a PATCH', 'PATCH', {
    headers: [JSON_HEADER()],
    body: { type: 'json', raw: '{\n  "role": "lead"\n}' },
    testScript: echoesBody('PATCH', 'role', 'lead'),
  }),
  http('Echo a DELETE', 'DELETE', {
    params: [row('id', '42')],
    testScript: `const echo = rs.response.json();

rs.test('the server received a DELETE for item 42', () => {
  rs.expect(echo.method).to.equal('DELETE');
  rs.expect(echo.query.id).to.equal('42');
});`,
  }),
  http('Headers only (HEAD)', 'HEAD', {
    testScript: `rs.test('headers arrive without a body', () => {
  rs.response.to.have.status(200);
  rs.expect(rs.response.text()).to.equal('');
});`,
  }),
  http('Allowed methods (OPTIONS)', 'OPTIONS', {
    testScript: `rs.test('responds with a 2xx status', () => {
  rs.response.to.be.success;
});`,
  }),
  http('Echo a form', 'POST', {
    body: {
      type: 'x-www-form-urlencoded',
      formData: [
        { ...row('name', 'Ada'), type: 'text' },
        { ...row('language', 'English'), type: 'text' },
      ],
    },
    testScript: `rs.test('the form was encoded', () => {
  rs.expect(rs.response.json().body).to.equal('name=Ada&language=English');
});`,
  }),
  http('Echo a multipart form', 'POST', {
    body: {
      type: 'form-data',
      formData: [
        { ...row('name', '{{userName}}'), type: 'text' },
        { ...row('language', 'English'), type: 'text' },
      ],
    },
    testScript: `const echo = rs.response.json();

rs.test('the form was sent in parts', () => {
  rs.expect(echo.headers['content-type']).to.include('multipart/form-data');
  rs.expect(echo.body).to.include('name="language"');
});`,
  }),
  http('Send a bearer token', 'GET', {
    auth: { type: 'bearer', bearer: { token: 'demo-token' } },
    testScript: `rs.test('the token was sent', () => {
  rs.expect(rs.response.json().headers.authorization).to.equal('Bearer demo-token');
});`,
  }),
  http('Call another request first', 'GET', {
    headers: [row('X-Started-At', '{{startedAt}}')],
    preRequestScript: `// Fetch a value from another request and use it in this one.
const first = await rs.sendRequest('{{echoUrl}}?step=1');
rs.variables.set('startedAt', first.json().timestamp);`,
    testScript: `rs.test('the value from the first request was sent', () => {
  rs.expect(rs.response.json().headers['x-started-at']).to.equal(rs.variables.get('startedAt'));
});`,
  }),
];

const graphqlItems = (): CollectionItem[] => [
  http('GraphQL query', 'POST', {
    url: ECHO_URLS.graphql,
    body: { type: 'graphql', raw: ECHO_GRAPHQL_QUERY },
    testScript: `rs.test('the query has no errors', () => {
  const body = rs.response.json();
  rs.expect(body.errors).to.be.undefined;
  rs.expect(body.data.echo.message).to.equal('hello');
});`,
  }),
  http('GraphQL mutation', 'POST', {
    url: ECHO_URLS.graphql,
    body: {
      type: 'graphql',
      raw: 'mutation Echo($input: EchoInput!) {\n  echo(input: $input) {\n    message\n    operation\n  }\n}',
      graphqlVariables: '{\n  "input": { "message": "{{message}}" }\n}',
    },
    preRequestScript: `rs.variables.set('message', 'sent at ' + new Date().toISOString());`,
    testScript: `rs.test('the message from the pre-request script came back', () => {
  rs.expect(rs.response.json().data.echo.message).to.equal(rs.variables.get('message'));
});`,
  }),
];

/** The part of the server's `.proto` that the items call: a stream needs one to run on web. */
const ECHO_PROTO = `syntax = "proto3";

package echo.v1;

service EchoService {
  rpc UnaryEcho(EchoRequest) returns (EchoReply);
  rpc ServerStreamingEcho(EchoRequest) returns (stream EchoReply);
}

message EchoRequest {
  string message = 1;
  // How many replies to stream (1-10).
  int32 count = 2;
}

message EchoReply {
  string message = 1;
  int32 index = 2;
}
`;

const grpcItems = (): CollectionItem[] => {
  const common = {
    type: 'grpc',
    url: ECHO_URLS.grpc,
    service: 'echo.v1.EchoService',
    auth: { type: 'none' },
    schema: { kind: 'proto', fileName: 'echo.proto', text: ECHO_PROTO },
  } as const;
  return [
    item({
      ...common,
      metadata: [],
      id: uuidv4(),
      name: 'gRPC unary echo',
      methodType: 'unary',
      method: 'UnaryEcho',
      message: '{\n  "message": "hello"\n}',
      preRequestScript: `// The server returns x-echo-* metadata.
rs.request.metadata['x-echo-trace'] = 'trace-' + Date.now();`,
      testScript: `rs.test('the message came back', () => {
  rs.expect(rs.response.json().message).to.include('hello');
});

rs.test('the metadata came back', () => {
  rs.expect(rs.response.metadata.get('x-echo-trace')).to.include('trace-');
});`,
    }),
    item({
      ...common,
      metadata: [],
      id: uuidv4(),
      name: 'gRPC server stream',
      methodType: 'server-streaming',
      method: 'ServerStreamingEcho',
      message: '{\n  "message": "hello",\n  "count": 3\n}',
      testScript: `rs.test('three messages arrived', () => {
  rs.expect(rs.response.messages.count()).to.equal(3);
});`,
    }),
  ];
};

/**
 * A ready-to-run collection against the public echo server (or the
 * VITE_ECHO_* overrides on self-hosted builds), with an item for everything
 * the server speaks that also works on web, and scripts that show what
 * pre-request and test scripts can do. Kafka and MQTT need a broker.
 */
export function buildSampleCollection(): Collection {
  return {
    id: uuidv4(),
    name: SAMPLE_COLLECTION_NAME,
    description:
      'A tour of Restura against the echo server, which sends back what it receives. ' +
      'Send a request and open the Tests tab of its response, or connect WebSocket, Socket.IO and MCP.\n\n' +
      '- **Echo a GET** saves the time from its response, and **Echo a JSON POST** sends it as `{{lastEcho}}`.\n' +
      '- **Echo a JSON POST** has a pre-request script that sets a variable and signs the request.\n' +
      '- **Call another request first** gets a value from another request in its pre-request script.\n' +
      `- The HTTP requests need the **${SAMPLE_ENVIRONMENT_NAME}** environment. It sets \`{{echoUrl}}\`, \`{{greeting}}\` and \`{{userName}}\`.\n` +
      '- `{{lastEcho}}` is a collection variable (Collection settings → Variables).\n\n' +
      'Delete the collection whenever you like.',
    // A collection variable hides an environment variable of the same name.
    variables: [row('lastEcho', 'send Echo a GET to fill this in')],
    items: [
      folder('HTTP', httpItems()),
      folder('GraphQL', graphqlItems()),
      folder('gRPC', grpcItems()),
      item({
        id: uuidv4(),
        name: 'SSE stream',
        type: 'sse',
        url: ECHO_URLS.sse,
        headers: [],
        params: [],
        auth: { type: 'none' },
        reconnectOnResume: true,
        testScript: `rs.test('events arrived', () => {
  rs.expect(rs.response.messages.count()).to.be.above(0);
  rs.expect(rs.response.messages.idx(0).message).to.equal('connected');
});`,
      }),
      item({
        id: uuidv4(),
        name: 'WebSocket echo',
        type: 'websocket',
        url: ECHO_URLS.websocket,
        protocols: [],
        headers: [],
        message: { body: 'hello', format: 'text' },
        templates: [{ name: 'JSON message', body: '{ "hello": "world" }', format: 'json' }],
        frameAssertion: {
          enabled: true,
          script: `rs.test('the server echoed the message', () => {
  rs.expect(rs.response.json().echo).to.equal(true);
});`,
        },
      }),
      item({
        id: uuidv4(),
        name: 'Socket.IO echo',
        type: 'socketio',
        url: ECHO_URLS.socketio,
        namespace: '/',
        path: '/socket.io',
        handshakeAuth: [],
        query: [],
        headers: [],
        transports: ['websocket', 'polling'],
        subscribedEvents: [],
        emit: { eventName: 'greet', args: '{ "name": "Ada" }', ack: false },
        templates: [
          { name: 'Ask for an acknowledgement', eventName: 'greet', args: '"hello"', ack: true },
          {
            name: 'Get asked for one',
            eventName: 'request-ack',
            args: '"Are you there?"',
            ack: false,
          },
        ],
        messageAssertion: {
          enabled: true,
          script: `rs.test('the event has arguments', () => {
  rs.expect(rs.response.json()).to.be.an('array').that.is.not.empty;
});`,
        },
      }),
      item({
        id: uuidv4(),
        name: 'MCP tool call',
        type: 'mcp',
        url: ECHO_URLS.mcp,
        transport: 'streamable-http',
        headers: [],
        auth: { type: 'none' },
        defaultMethod: 'tools/call',
        defaultParams: '{\n  "name": "echo",\n  "arguments": { "text": "hello" }\n}',
        testScript: `rs.test('the tool answered', () => {
  const { result } = rs.response.json();
  rs.expect(result.isError).to.not.equal(true);
  rs.expect(result.content[0].text).to.include('echo:');
});`,
      }),
    ],
  };
}

/** The sample's own environment: it applies to that collection only and is deleted with it. */
export function buildSampleEnvironment(collectionId: string): Environment {
  return {
    id: uuidv4(),
    name: SAMPLE_ENVIRONMENT_NAME,
    collectionId,
    variables: [
      row('echoUrl', ECHO_URLS.http),
      row('greeting', 'hello from the sample environment'),
      row('userName', 'Grace'),
    ],
  };
}
