import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { fromIni, fromTokenFile } from '@aws-sdk/credential-providers';
import { AzureCliCredential, WorkloadIdentityCredential } from '@azure/identity';
import { SecretClient, type SecretClientOptions } from '@azure/keyvault-secrets';
import type { ExternalSecretProfile } from '@shared/secrets/external-secret-profile';
import {
  createExternalSecretResolver,
  ExternalSecretError,
  type ExternalSecretReference,
  type ExternalSecretResolver,
} from '@shared/secrets/external-secret-resolver';
import { accessGoogleSecret, GOOGLE_SECRET_SCOPES } from '@shared/secrets/google-secret-manager';
import { GoogleAuth } from 'google-auth-library';
import { createServiceAgent } from './service-fetch';

export type DesktopExternalSecretProfile = ExternalSecretProfile;

let profiles: DesktopExternalSecretProfile[] = [];
export function replaceExternalSecretProfiles(next: readonly DesktopExternalSecretProfile[]): void {
  profiles = [...next];
}
function profileFor(ref: ExternalSecretReference): DesktopExternalSecretProfile {
  const profile = profiles.find(
    (candidate) => candidate.id === ref.profileId && candidate.provider === ref.provider
  );
  if (!profile) throw new ExternalSecretError('profile-unavailable', ref.provider, ref.label);
  return profile;
}

/** Azure takes an agent per request, which its own proxy handling leaves alone. */
function azureClientOptions(): Pick<SecretClientOptions, 'additionalPolicies'> {
  const agent = createServiceAgent();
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

/** Main-process-only official-SDK resolver. It deliberately has no custom endpoints or default chain. */
export const desktopExternalSecretResolver: ExternalSecretResolver = createExternalSecretResolver([
  {
    provider: 'aws-secrets-manager',
    async resolve(ref, options) {
      const p = profileFor(ref) as Extract<
        DesktopExternalSecretProfile,
        { provider: 'aws-secrets-manager' }
      >;
      const requestHandler = { httpsAgent: createServiceAgent() };
      // The sign-in calls (STS, SSO) take the same route as the store itself.
      const clientConfig = { requestHandler };
      const credentials =
        p.auth.kind === 'named-profile'
          ? fromIni({ profile: p.auth.profile, clientConfig })
          : fromTokenFile({
              clientConfig,
              roleArn: p.auth.roleArn,
              webIdentityTokenFile: p.auth.tokenFile,
              ...(p.auth.sessionName ? { roleSessionName: p.auth.sessionName } : {}),
            });
      const client = new SecretsManagerClient({ region: p.region, credentials, requestHandler });
      try {
        const result = await client.send(
          new GetSecretValueCommand({
            SecretId: ref.secretId,
            ...(ref.selector ? { VersionStage: ref.selector } : {}),
          }),
          { abortSignal: options?.signal }
        );
        if (!result.SecretString)
          throw new ExternalSecretError('not-found', ref.provider, ref.label);
        return result.SecretString;
      } finally {
        client.destroy();
      }
    },
  },
  {
    provider: 'google-secret-manager',
    async resolve(ref, options) {
      const p = profileFor(ref) as Extract<
        DesktopExternalSecretProfile,
        { provider: 'google-secret-manager' }
      >;
      if (!/^[A-Za-z0-9_-]+$/.test(ref.secretId))
        throw new ExternalSecretError('not-found', ref.provider, ref.label);
      const auth = new GoogleAuth({
        keyFilename: p.auth.credentialConfigFile,
        scopes: GOOGLE_SECRET_SCOPES,
        clientOptions: { transporterOptions: { agent: createServiceAgent() } },
      });
      const value = await accessGoogleSecret(
        auth,
        { projectId: p.projectId, secretId: ref.secretId, version: ref.selector },
        options?.signal
      );
      if (!value) throw new ExternalSecretError('not-found', ref.provider, ref.label);
      return value;
    },
  },
  {
    provider: 'azure-key-vault',
    async resolve(ref, options) {
      const p = profileFor(ref) as Extract<
        DesktopExternalSecretProfile,
        { provider: 'azure-key-vault' }
      >;
      const clientOptions = azureClientOptions();
      const credential =
        p.auth.kind === 'named-profile'
          ? new AzureCliCredential(
              p.auth.subscription ? { subscription: p.auth.subscription } : undefined
            )
          : new WorkloadIdentityCredential({
              tenantId: p.auth.tenantId,
              clientId: p.auth.clientId,
              tokenFilePath: p.auth.tokenFile,
              ...clientOptions,
            });
      const result = await new SecretClient(
        `https://${p.vaultName}.vault.azure.net`,
        credential,
        clientOptions
      ).getSecret(ref.secretId, {
        version: ref.selector,
        ...(options?.signal ? { abortSignal: options.signal } : {}),
      });
      if (!result.value) throw new ExternalSecretError('not-found', ref.provider, ref.label);
      return result.value;
    },
  },
]);
