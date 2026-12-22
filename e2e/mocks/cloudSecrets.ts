import { generateKeyPairSync } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:https';
import { join } from 'node:path';
import type { ExternalSecretProfile } from '../../shared/secrets/external-secret-profile';
import type { ExternalSecretReference } from '../../shared/secrets/external-secret-resolver';
import { bindLocalhost, closeServer } from '../utils/serverHelpers';

/**
 * The cloud secret stores, their sign-in services and Langfuse, under their real
 * host names. Reached only through a proxy that leads every tunnel here, so the
 * official SDKs run unchanged.
 */
const TENANT = '11111111-2222-3333-4444-555555555555';
const SIGN_IN = 'https://login.microsoftonline.com';
const REGION = 'eu-west-1';
export const LANGFUSE_HOST = 'langfuse.corp.example';

export const CLOUD_HOSTS = [
  `sts.${REGION}.amazonaws.com`,
  `secretsmanager.${REGION}.amazonaws.com`,
  'oauth2.googleapis.com',
  'secretmanager.googleapis.com',
  'login.microsoftonline.com',
  'corp-vault.vault.azure.net',
  LANGFUSE_HOST,
];

type Reply = { status?: number; type?: string; headers?: Record<string, string>; body: unknown };

const later = (): string => new Date(Date.now() + 3_600_000).toISOString();

const routes = new Map<string, (req: IncomingMessage) => Reply>(
  Object.entries({
    [`sts.${REGION}.amazonaws.com`]: () => ({
      type: 'text/xml',
      body:
        '<AssumeRoleWithWebIdentityResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/">' +
        '<AssumeRoleWithWebIdentityResult><Credentials><AccessKeyId>ASIAMOCK</AccessKeyId>' +
        '<SecretAccessKey>mock</SecretAccessKey><SessionToken>aws-session</SessionToken>' +
        `<Expiration>${later()}</Expiration></Credentials></AssumeRoleWithWebIdentityResult>` +
        '</AssumeRoleWithWebIdentityResponse>',
    }),
    [`secretsmanager.${REGION}.amazonaws.com`]: (req) =>
      req.headers['x-amz-security-token'] === 'aws-session'
        ? { type: 'application/x-amz-json-1.1', body: { SecretString: 'aws-value' } }
        : { status: 400, body: { __type: 'UnrecognizedClientException' } },
    'oauth2.googleapis.com': () => ({
      body: { access_token: 'google-token', expires_in: 3600, token_type: 'Bearer' },
    }),
    'secretmanager.googleapis.com': (req) =>
      req.headers.authorization === 'Bearer google-token' &&
      req.url === '/v1/projects/corp/secrets/db/versions/latest:access'
        ? { body: { payload: { data: Buffer.from('google-välue').toString('base64') } } }
        : { status: 403, body: { error: { code: 403, status: 'PERMISSION_DENIED' } } },
    'login.microsoftonline.com': (req) =>
      req.url?.includes('.well-known')
        ? {
            body: {
              token_endpoint: `${SIGN_IN}/${TENANT}/oauth2/v2.0/token`,
              authorization_endpoint: `${SIGN_IN}/${TENANT}/oauth2/v2.0/authorize`,
              issuer: `${SIGN_IN}/${TENANT}/v2.0`,
              jwks_uri: `${SIGN_IN}/${TENANT}/discovery/v2.0/keys`,
            },
          }
        : { body: { access_token: 'azure-token', expires_in: 3600, token_type: 'Bearer' } },
    'corp-vault.vault.azure.net': (req) =>
      req.headers.authorization === 'Bearer azure-token'
        ? {
            body: { value: 'azure-value', id: 'https://corp-vault.vault.azure.net/secrets/db/1' },
          }
        : {
            status: 401,
            headers: {
              'www-authenticate': `Bearer authorization="${SIGN_IN}/${TENANT}", resource="https://vault.azure.net"`,
            },
            body: {},
          },
    [LANGFUSE_HOST]: () => ({ body: {} }),
  } satisfies Record<string, (req: IncomingMessage) => Reply>)
);

export interface MockCloudHandle {
  port: number;
  requests: Array<{ host: string; path: string; headers: IncomingMessage['headers'] }>;
  close: () => Promise<void>;
}

export async function startMockCloud(tls: { key: Buffer; cert: Buffer }): Promise<MockCloudHandle> {
  const requests: MockCloudHandle['requests'] = [];
  const server = createServer(tls, (req: IncomingMessage, res: ServerResponse) => {
    const host = String(req.headers.host).split(':')[0] ?? '';
    requests.push({ host, path: req.url ?? '', headers: req.headers });
    req.resume().on('end', () => {
      const route = routes.get(host);
      const reply = typeof route === 'function' ? route(req) : { status: 404, body: {} };
      res.writeHead(reply.status ?? 200, {
        'content-type': reply.type ?? 'application/json',
        ...reply.headers,
      });
      res.end(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body));
    });
  });
  const port = await bindLocalhost(server);
  return { port, requests, close: () => closeServer(server) };
}

export interface CloudCase {
  name: string;
  profile: ExternalSecretProfile;
  reference: ExternalSecretReference;
  value: string;
  /** Every host the SDK has to reach. */
  hosts: string[];
}

/** An AWS config file whose `corp` profile signs in at STS, as SSO and role profiles do. */
export function writeAwsProfile(dir: string): string {
  const tokenFile = join(dir, 'aws-token');
  writeFileSync(tokenFile, 'workload-token');
  const file = join(dir, 'aws-config');
  writeFileSync(
    file,
    `[profile corp]\nregion = ${REGION}\n` +
      `role_arn = arn:aws:iam::123456789012:role/restura\nweb_identity_token_file = ${tokenFile}\n`
  );
  return file;
}

/** One profile per store, with the credential files it needs written to `dir`. */
export function cloudCases(dir: string): CloudCase[] {
  const tokenFile = join(dir, 'token');
  writeFileSync(tokenFile, 'workload-token');
  const credentialConfigFile = join(dir, 'google.json');
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  writeFileSync(
    credentialConfigFile,
    JSON.stringify({
      type: 'service_account',
      client_email: 'ci@corp.iam.gserviceaccount.com',
      private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    })
  );
  const [sts, aws, oauth, google, microsoft, vault] = CLOUD_HOSTS as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  const secret = { kind: 'external', secretId: 'db' } as const;
  return [
    {
      name: 'AWS Secrets Manager',
      profile: {
        id: 'aws',
        label: 'AWS',
        provider: 'aws-secrets-manager',
        region: REGION,
        auth: {
          kind: 'workload-identity',
          roleArn: 'arn:aws:iam::123456789012:role/restura',
          tokenFile,
        },
      },
      reference: { ...secret, provider: 'aws-secrets-manager', profileId: 'aws' },
      value: 'aws-value',
      hosts: [sts, aws],
    },
    {
      name: 'Google Secret Manager',
      profile: {
        id: 'google',
        label: 'Google',
        provider: 'google-secret-manager',
        projectId: 'corp',
        auth: { kind: 'workload-identity', credentialConfigFile },
      },
      reference: { ...secret, provider: 'google-secret-manager', profileId: 'google' },
      value: 'google-välue',
      hosts: [oauth, google],
    },
    {
      name: 'Azure Key Vault',
      profile: {
        id: 'azure',
        label: 'Azure',
        provider: 'azure-key-vault',
        vaultName: 'corp-vault',
        auth: { kind: 'workload-identity', tenantId: TENANT, clientId: TENANT, tokenFile },
      },
      reference: { ...secret, provider: 'azure-key-vault', profileId: 'azure' },
      value: 'azure-value',
      hosts: [microsoft, vault],
    },
  ];
}
