import { v4 as uuid } from 'uuid';
import { migrateScriptPmToRs } from '@/features/scripts/lib/scriptMigrations';
import type { AuthConfig, KeyValue } from '@/types';
import type { LostAuth } from './hoppscotch';
import type { ImportWarning } from './types';

/**
 * Block conversions shared by the Bruno HTTP importer (`./bruno.ts`) and the
 * gRPC / WebSocket one (`./brunoStreaming.ts`): auth, headers, scripts.
 */

/**
 * Why a Bruno auth mode that converted to `none` is lossy: an explicit
 * `none`, or a mode Restura does not support (already reported as
 * `unsupported-auth`). `inherit` is exactly Restura's semantics.
 */
export function bruLostAuth(mode: string | undefined, converted: AuthConfig): LostAuth | undefined {
  if (!mode || mode === 'inherit' || converted.type !== 'none') return undefined;
  return mode === 'none' ? { kind: 'explicit-none' } : { kind: 'unsupported', type: mode };
}

export function unmodelled(construct: string, requestName: string, detail: string): ImportWarning {
  return { kind: 'unmodelled-construct', construct, requestName, detail };
}

export function bruHeaders(raw: unknown): KeyValue[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isRecord).map((h) => ({
    id: uuid(),
    key: typeof h.name === 'string' ? h.name : '',
    value: typeof h.value === 'string' ? h.value : '',
    enabled: h.enabled !== false,
  }));
}

/** `script:pre-request` → pre-request; `script:post-response` + `tests` → test script. */
export function bruScripts(bru: Record<string, unknown>): {
  preRequestScript?: string;
  testScript?: string;
} {
  const script = isRecord(bru.script) ? bru.script : undefined;
  const preReqScript = typeof script?.req === 'string' ? script.req : undefined;
  const postResScript = typeof script?.res === 'string' ? script.res : undefined;
  const testsBlock = typeof bru.tests === 'string' ? bru.tests : undefined;
  const testScriptParts = [postResScript, testsBlock].filter(
    (s): s is string => typeof s === 'string' && s.length > 0
  );
  const testScript =
    testScriptParts.length > 0 ? testScriptParts.join('\n\n// --- tests block ---\n\n') : undefined;
  // Bruno uses Postman's pm.* namespace; normalize to native rs.* on import.
  return {
    ...(preReqScript ? { preRequestScript: migrateScriptPmToRs(preReqScript) } : {}),
    ...(testScript ? { testScript: migrateScriptPmToRs(testScript) } : {}),
  };
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function bruAuthToInternal(
  authBlocks: Record<string, unknown> | undefined,
  declaredType: string | undefined,
  name: string,
  warnings: ImportWarning[]
): AuthConfig {
  if (!declaredType || declaredType === 'none' || declaredType === 'inherit') {
    return { type: 'none' };
  }
  const block = isRecord(authBlocks?.[declaredType])
    ? (authBlocks?.[declaredType] as Record<string, unknown>)
    : {};
  const str = (k: string): string => (typeof block[k] === 'string' ? (block[k] as string) : '');

  switch (declaredType) {
    case 'basic':
      return { type: 'basic', basic: { username: str('username'), password: str('password') } };
    case 'bearer':
      return { type: 'bearer', bearer: { token: str('token') } };
    case 'apikey':
      return {
        type: 'api-key',
        apiKey: {
          key: str('key'),
          value: str('value'),
          in: block.placement === 'queryparams' ? 'query' : 'header',
        },
      };
    case 'awsv4':
      return {
        type: 'aws-signature',
        awsSignature: {
          accessKey: str('accessKeyId'),
          secretKey: str('secretAccessKey'),
          region: str('region') || 'us-east-1',
          service: str('service') || 'execute-api',
        },
      };
    case 'digest':
      return { type: 'digest', digest: { username: str('username'), password: str('password') } };
    case 'oauth2': {
      const grantTypeRaw = str('grantType');
      type OAuth2Grant = NonNullable<NonNullable<AuthConfig['oauth2']>['grantType']>;
      let grantType: OAuth2Grant | undefined;
      if (grantTypeRaw === 'authorization_code') grantType = 'authorization_code';
      else if (grantTypeRaw === 'client_credentials') grantType = 'client_credentials';
      else if (grantTypeRaw === 'password') grantType = 'password';
      else if (grantTypeRaw === 'device_code' || grantTypeRaw === 'device_authorization')
        grantType = 'device_code';
      return {
        type: 'oauth2',
        oauth2: {
          accessToken: str('accessToken'),
          ...(grantType ? { grantType } : {}),
          ...(str('clientId') ? { clientId: str('clientId') } : {}),
          ...(str('clientSecret') ? { clientSecret: str('clientSecret') } : {}),
          ...(str('callbackUrl') ? { redirectUri: str('callbackUrl') } : {}),
          ...(str('authorizationUrl') ? { authorizationUrl: str('authorizationUrl') } : {}),
          ...(str('accessTokenUrl') ? { tokenUrl: str('accessTokenUrl') } : {}),
          ...(str('scope') ? { scope: str('scope') } : {}),
        },
      };
    }
    case 'oauth1': {
      const sm = str('signatureMethod');
      const signatureMethod =
        sm === 'HMAC-SHA1' || sm === 'HMAC-SHA256' || sm === 'PLAINTEXT' ? sm : undefined;
      return {
        type: 'oauth1',
        oauth1: {
          consumerKey: str('consumerKey'),
          consumerSecret: str('consumerSecret'),
          ...(str('accessToken') ? { accessToken: str('accessToken') } : {}),
          ...(str('accessTokenSecret') ? { accessTokenSecret: str('accessTokenSecret') } : {}),
          ...(signatureMethod ? { signatureMethod } : {}),
          ...(str('realm') ? { realm: str('realm') } : {}),
          ...(str('nonce') ? { nonce: str('nonce') } : {}),
          ...(str('timestamp') ? { timestamp: str('timestamp') } : {}),
        },
      };
    }
    case 'ntlm': {
      return {
        type: 'ntlm',
        ntlm: {
          username: str('username'),
          password: str('password'),
          ...(str('domain') ? { domain: str('domain') } : {}),
          ...(str('workstation') ? { workstation: str('workstation') } : {}),
        },
      };
    }
    case 'wsse': {
      return { type: 'wsse', wsse: { username: str('username'), password: str('password') } };
    }
    default:
      warnings.push({ kind: 'unsupported-auth', authType: declaredType, requestName: name });
      return { type: 'none' };
  }
}
