import type { Agent as HttpsAgent } from 'node:https';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { fromIni, fromTokenFile } from '@aws-sdk/credential-providers';
import { AzureCliCredential, WorkloadIdentityCredential } from '@azure/identity';
import { SecretClient, type SecretClientOptions } from '@azure/keyvault-secrets';
import type { ExternalSecretProfile } from '@shared/secrets/external-secret-profile';
import {
  createExternalSecretResolver,
  ExternalSecretError,
  type ExternalSecretProvider,
  type ExternalSecretReference,
} from '@shared/secrets/external-secret-resolver';
import { accessGoogleSecret, GOOGLE_SECRET_SCOPES } from '@shared/secrets/google-secret-manager';
import { GoogleAuth } from 'google-auth-library';
import { envProxyAgent } from './envProxy.js';

export type { ExternalSecretProfile } from '@shared/secrets/external-secret-profile';

function profileFor(
  reference: ExternalSecretReference,
  profiles: readonly ExternalSecretProfile[]
): ExternalSecretProfile {
  const profile = profiles.find((candidate) => candidate.id === reference.profileId);
  if (!profile || profile.provider !== reference.provider)
    throw new ExternalSecretError('profile-unavailable', reference.provider, reference.label);
  return profile;
}

/** Azure takes an agent per request, which its own proxy handling leaves alone. */
function azureClientOptions(): Pick<SecretClientOptions, 'additionalPolicies'> {
  const agent = envProxyAgent();
  return {
    additionalPolicies: [
      {
        position: 'perCall',
        policy: {
          name: 'resturaProxyAgent',
          sendRequest(request, next) {
            request.agent = agent;
            return next(request);
          },
        },
      },
    ],
  };
}

/** Creates official-SDK provider adapters. No default credential chain or custom endpoint is used. */
export function createSdkExternalSecretResolver(profiles: readonly ExternalSecretProfile[]) {
  const providers: ExternalSecretProvider[] = [
    {
      provider: 'aws-secrets-manager',
      async resolve(reference, options) {
        const profile = profileFor(reference, profiles) as Extract<
          ExternalSecretProfile,
          { provider: 'aws-secrets-manager' }
        >;
        const requestHandler = { httpsAgent: envProxyAgent() as HttpsAgent };
        // The sign-in calls (STS, SSO) take the same route as the store itself.
        const clientConfig = { requestHandler };
        const credentials =
          profile.auth.kind === 'named-profile'
            ? fromIni({ profile: profile.auth.profile, clientConfig })
            : fromTokenFile({
                clientConfig,
                roleArn: profile.auth.roleArn,
                webIdentityTokenFile: profile.auth.tokenFile,
                ...(profile.auth.sessionName ? { roleSessionName: profile.auth.sessionName } : {}),
              });
        const client = new SecretsManagerClient({
          region: profile.region,
          credentials,
          requestHandler,
        });
        try {
          const response = await client.send(
            new GetSecretValueCommand({
              SecretId: reference.secretId,
              ...(reference.selector ? { VersionStage: reference.selector } : {}),
            }),
            { abortSignal: options?.signal }
          );
          if (typeof response.SecretString !== 'string' || response.SecretString.length === 0)
            throw new ExternalSecretError('not-found', reference.provider, reference.label);
          return response.SecretString;
        } finally {
          client.destroy();
        }
      },
    },
    {
      provider: 'google-secret-manager',
      async resolve(reference, options) {
        const profile = profileFor(reference, profiles) as Extract<
          ExternalSecretProfile,
          { provider: 'google-secret-manager' }
        >;
        if (!/^[A-Za-z0-9_-]+$/.test(reference.secretId))
          throw new ExternalSecretError('not-found', reference.provider, reference.label);
        const auth = new GoogleAuth({
          keyFilename: profile.auth.credentialConfigFile,
          scopes: GOOGLE_SECRET_SCOPES,
          clientOptions: { transporterOptions: { agent: envProxyAgent() } },
        });
        const value = await accessGoogleSecret(
          auth,
          {
            projectId: profile.projectId,
            secretId: reference.secretId,
            version: reference.selector,
          },
          options?.signal
        );
        if (!value) throw new ExternalSecretError('not-found', reference.provider, reference.label);
        return value;
      },
    },
    {
      provider: 'azure-key-vault',
      async resolve(reference, options) {
        const profile = profileFor(reference, profiles) as Extract<
          ExternalSecretProfile,
          { provider: 'azure-key-vault' }
        >;
        const clientOptions = azureClientOptions();
        const credential =
          profile.auth.kind === 'named-profile'
            ? new AzureCliCredential(
                profile.auth.subscription ? { subscription: profile.auth.subscription } : undefined
              )
            : new WorkloadIdentityCredential({
                tenantId: profile.auth.tenantId,
                clientId: profile.auth.clientId,
                tokenFilePath: profile.auth.tokenFile,
                ...clientOptions,
              });
        const client = new SecretClient(
          `https://${profile.vaultName}.vault.azure.net`,
          credential,
          clientOptions
        );
        const secret = await client.getSecret(reference.secretId, {
          version: reference.selector,
          ...(options?.signal ? { abortSignal: options.signal } : {}),
        });
        if (!secret.value)
          throw new ExternalSecretError('not-found', reference.provider, reference.label);
        return secret.value;
      },
    },
  ];
  return createExternalSecretResolver(providers);
}
