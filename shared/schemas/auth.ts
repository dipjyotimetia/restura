import { z } from 'zod';
import { secretValueSchema } from '../secrets/secret-ref';

/** Request auth (`AuthConfig` in `shared/types/auth.ts`), shared by every saved request kind. */
export const authConfigSchema = z.object({
  type: z.enum([
    'none',
    'basic',
    'bearer',
    'api-key',
    'oauth2',
    'digest',
    'aws-signature',
    'oauth1',
    'ntlm',
    'wsse',
  ]),
  inherit: z.boolean().optional(),
  basic: z
    .object({
      username: z.string(),
      password: secretValueSchema,
    })
    .optional(),
  bearer: z
    .object({
      token: secretValueSchema,
    })
    .optional(),
  apiKey: z
    .object({
      key: z.string(),
      value: secretValueSchema,
      in: z.enum(['header', 'query']),
    })
    .optional(),
  oauth2: z
    .object({
      // Optional: the token is fetched AFTER the user fills clientId/tokenUrl/etc.
      // Requiring it rejected every pre-token config edit (validateRequestUpdate
      // throws → updateRequest drops it), making OAuth2 unconfigurable in the UI.
      accessToken: secretValueSchema.optional(),
      tokenType: z.string().optional(),
      refreshToken: secretValueSchema.optional(),
      expiresAt: z.number().optional(),
      scopes: z.array(z.string()).optional(),
      grantType: z
        .enum(['authorization_code', 'client_credentials', 'password', 'device_code'])
        .optional(),
      clientId: z.string().optional(),
      clientSecret: secretValueSchema.optional(),
      clientAuthentication: z.enum(['body', 'basic']).optional(),
      authorizationUrl: z.string().optional(),
      tokenUrl: z.string().optional(),
      deviceAuthorizationUrl: z.string().optional(),
      scope: z.string().optional(),
      redirectUri: z.string().optional(),
      issuer: z.string().optional(),
      username: z.string().optional(),
      password: secretValueSchema.optional(),
    })
    .optional(),
  digest: z
    .object({
      username: z.string(),
      password: secretValueSchema,
    })
    .optional(),
  awsSignature: z
    .object({
      accessKey: z.string(),
      secretKey: secretValueSchema,
      sessionToken: secretValueSchema.optional(),
      region: z.string(),
      service: z.string(),
    })
    .optional(),
  oauth1: z
    .object({
      consumerKey: z.string(),
      consumerSecret: secretValueSchema,
      accessToken: secretValueSchema.optional(),
      accessTokenSecret: secretValueSchema.optional(),
      signatureMethod: z.enum(['HMAC-SHA1', 'HMAC-SHA256', 'PLAINTEXT']).optional(),
      realm: z.string().optional(),
      nonce: z.string().optional(),
      timestamp: z.string().optional(),
      addParamsToBody: z.boolean().optional(),
    })
    .optional(),
  ntlm: z
    .object({
      username: z.string(),
      password: secretValueSchema,
      domain: z.string().optional(),
      workstation: z.string().optional(),
    })
    .optional(),
  wsse: z
    .object({
      username: z.string(),
      password: secretValueSchema,
      passwordType: z.enum(['PasswordDigest', 'PasswordText']).optional(),
    })
    .optional(),
});
