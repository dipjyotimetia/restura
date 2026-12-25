import type { SecretValue } from '@shared/secrets/secret-ref';
import { v4 as uuid } from 'uuid';
import type {
  AuthConfig,
  GrpcRequest,
  InsomniaResource,
  KeyValue,
  WebSocketRequest,
} from '@/types';
import { grpcMethodPath, grpcUrlToInsomnia, subprotocolHeaders } from './importers/streamMapping';

/**
 * Insomnia v4 export of gRPC and WebSocket requests in Insomnia's own shape
 * (#909): `grpc_request` (+ a `proto_file` for an uploaded `.proto`) and
 * `websocket_request` + `websocket_payload`. The inverse is
 * `importers/insomniaStreaming.ts`; what Insomnia cannot hold is reported by
 * `exportWarnings.ts` (`streamExportLosses`).
 */

/**
 * Render a SecretValue for text-only export formats (Insomnia, Bruno).
 * Inline values become plaintext (mirrors pre-SecretRef behaviour). Handles
 * become a `{{handle:<label>}}` placeholder so the export round-trips a
 * reference without leaking the keychain plaintext.
 */
function exportSecretValue(value: SecretValue | undefined): string {
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  if (value.kind === 'inline') return value.value;
  if (value.kind === 'external')
    return `{{external:${value.provider}:${value.profileId}:${value.secretId}${value.selector ? `:${value.selector}` : ''}}}`;
  return `{{handle:${value.label ?? value.id}}}`;
}

export function convertAuthToInsomnia(auth: AuthConfig): {
  type?: string;
  [key: string]: unknown;
} {
  // Insomnia's native export uses an empty authentication object for
  // no-auth; emitting `{ type: 'none' }` made importers (ours included)
  // treat it as an unknown scheme.
  if (auth.type === 'none') return {};
  switch (auth.type) {
    case 'basic':
      return {
        type: 'basic',
        username: auth.basic?.username || '',
        password: exportSecretValue(auth.basic?.password),
      };
    case 'bearer':
      return {
        type: 'bearer',
        token: exportSecretValue(auth.bearer?.token),
      };
    case 'api-key':
      return {
        type: 'apikey',
        key: auth.apiKey?.key || '',
        value: exportSecretValue(auth.apiKey?.value),
        addTo: auth.apiKey?.in === 'query' ? 'queryParams' : 'header',
      };
    case 'oauth2':
      return {
        type: 'oauth2',
        accessToken: exportSecretValue(auth.oauth2?.accessToken),
        ...(auth.oauth2?.tokenType ? { tokenPrefix: auth.oauth2.tokenType } : {}),
      };
    case 'digest':
    case 'ntlm': {
      const credentials = auth[auth.type];
      return {
        type: auth.type,
        username: credentials?.username ?? '',
        password: exportSecretValue(credentials?.password),
      };
    }
    case 'aws-signature':
      return {
        type: 'iam',
        accessKeyId: auth.awsSignature?.accessKey ?? '',
        secretAccessKey: exportSecretValue(auth.awsSignature?.secretKey),
        sessionToken: exportSecretValue(auth.awsSignature?.sessionToken),
        region: auth.awsSignature?.region ?? '',
        service: auth.awsSignature?.service ?? '',
      };
    case 'oauth1':
      return {
        type: 'oauth1',
        signatureMethod: auth.oauth1?.signatureMethod ?? 'HMAC-SHA1',
        consumerKey: auth.oauth1?.consumerKey ?? '',
        consumerSecret: exportSecretValue(auth.oauth1?.consumerSecret),
        tokenKey: exportSecretValue(auth.oauth1?.accessToken),
        tokenSecret: exportSecretValue(auth.oauth1?.accessTokenSecret),
        realm: auth.oauth1?.realm ?? '',
        nonce: auth.oauth1?.nonce ?? '',
        timestamp: auth.oauth1?.timestamp ?? '',
      };
    default:
      return {};
  }
}

const rows = (values: KeyValue[]) =>
  values.map((row) => ({ name: row.key, value: row.value, disabled: !row.enabled }));

/** The resources for one gRPC / WebSocket item under `parentId`. */
export function insomniaStreamResources(
  request: GrpcRequest | WebSocketRequest,
  name: string,
  parentId: string,
  workspaceId: string
): InsomniaResource[] {
  return request.type === 'grpc'
    ? grpcResources(request, name, parentId, workspaceId)
    : webSocketResources(request, name, parentId);
}

/**
 * Insomnia gRPC requests send no auth and record no method type (both are
 * reported); an uploaded single-file `.proto` travels as a `proto_file`.
 */
function grpcResources(
  request: GrpcRequest,
  name: string,
  parentId: string,
  workspaceId: string
): InsomniaResource[] {
  const resources: InsomniaResource[] = [];
  let protoFileId = '';
  if (request.schema?.kind === 'proto') {
    protoFileId = `pf_${uuid()}`;
    resources.push({
      _id: protoFileId,
      _type: 'proto_file',
      name: request.schema.fileName,
      protoText: request.schema.text,
      parentId: workspaceId,
    });
  }
  resources.push({
    _id: `greq_${uuid()}`,
    _type: 'grpc_request',
    name,
    description: '',
    url: grpcUrlToInsomnia(request.url),
    protoMethodName: grpcMethodPath(request.service, request.method),
    protoFileId,
    body: { text: request.message },
    metadata: rows(request.metadata),
    reflectionApi: { enabled: false, url: '', apiKey: '', module: '' },
    parentId,
  });
  return resources;
}

/**
 * Insomnia keeps one message per WebSocket request: the composer draft, or
 * the first saved message when the draft is empty. Subprotocols travel as a
 * `Sec-WebSocket-Protocol` header.
 */
function webSocketResources(
  request: WebSocketRequest,
  name: string,
  parentId: string
): InsomniaResource[] {
  const id = `ws-req_${uuid()}`;
  const resources: InsomniaResource[] = [
    {
      _id: id,
      _type: 'websocket_request',
      name,
      description: request.description ?? '',
      url: request.url,
      headers: rows([...request.headers, ...subprotocolHeaders(request.protocols)]),
      parameters: [],
      authentication: convertAuthToInsomnia(request.auth ?? { type: 'none' }),
      parentId,
    },
  ];
  const message =
    request.message.body !== '' ? { name: 'Message', ...request.message } : request.templates[0];
  if (message) {
    resources.push({
      _id: `ws-payload_${uuid()}`,
      _type: 'websocket_payload',
      name: message.name,
      value: message.body,
      mode: message.format === 'json' ? 'application/json' : 'text/plain',
      parentId: id,
    });
  }
  return resources;
}
