import { isRecord } from '../object-keys';
import { GRANT_OF_FLOW, isSuppliedToken } from './oauth2-to-internal';

type Block = Record<string, unknown>;

/** Restura's grants under the schema's `flow` names. It has none for the device grant. */
const FLOW_OF_GRANT = new Map([...GRANT_OF_FLOW].map(([flow, grant]) => [grant as unknown, flow]));

/** Where the schema has a setting that has another name in Restura; a group is a nested object. */
const SPEC_FIELD_OF = new Map<string, { field: string; group?: string }>([
  ['clientId', { group: 'credentials', field: 'clientId' }],
  ['clientSecret', { group: 'credentials', field: 'clientSecret' }],
  ['clientAuthentication', { group: 'credentials', field: 'placement' }],
  ['tokenUrl', { field: 'accessTokenUrl' }],
  ['redirectUri', { field: 'callbackUrl' }],
  ['username', { group: 'resourceOwner', field: 'username' }],
  ['password', { group: 'resourceOwner', field: 'password' }],
]);

/** Settings under one name in both, or that the schema has no place for (see ADR 0008). */
const SAME_NAME = [
  'authorizationUrl',
  'scope',
  'scopes',
  'accessToken',
  'tokenType',
  'refreshToken',
  'expiresAt',
  'deviceAuthorizationUrl',
  'issuer',
];

/**
 * OAuth 2.0 settings → OpenCollection block, inverse of `oauth2ToInternal`. What
 * the schema has a field for is written there, so that other tools can read it.
 * The rest (a stored token, the device grant, the MCP issuer) stays flat in the
 * block. `settings` holds its secrets as text already.
 */
export function oauth2ToOC(settings: Block): Block {
  const out: Block = { type: 'oauth2' };
  const flow = FLOW_OF_GRANT.get(settings.grantType);
  if (flow) out.flow = flow;
  else if (settings.grantType !== undefined) out.grantType = settings.grantType;
  for (const [key, value] of Object.entries(settings)) {
    if (value === undefined || key === 'grantType') continue;
    // A blank token is what the reader makes of a missing one.
    if (key === 'accessToken' && value === '') continue;
    if (key === 'expiresAt' && isSuppliedToken(settings)) continue;
    const { field, group } = SPEC_FIELD_OF.get(key) ?? { field: key };
    const written = field === 'placement' && value === 'basic' ? 'basic_auth_header' : value;
    if (group) out[group] = { ...(out[group] as Block | undefined), [field]: written };
    else out[field] = written;
  }
  return out;
}

/**
 * An edited `block`, as {@link oauth2ToOC} wrote it, with the keys that `onDisk`
 * has and Restura does not model. Every modelled key of `onDisk` goes, under
 * either name: an older Restura file has them flat, and those win when read.
 */
export function mergeOAuth2Block(onDisk: Block, block: Block): Block {
  const kept = { ...onDisk };
  for (const key of ['grantType', ...SAME_NAME, ...SPEC_FIELD_OF.keys()]) delete kept[key];
  for (const { field, group } of SPEC_FIELD_OF.values()) {
    const holder = group ? kept[group] : undefined;
    if (!group) delete kept[field];
    else if (isRecord(holder)) {
      const { [field]: _modelled, ...rest } = holder;
      if (Object.keys(rest).length > 0) kept[group] = rest;
      else delete kept[group];
    }
  }
  // A flow that Restura has no grant for stays until the edit names one.
  if (GRANT_OF_FLOW.has(kept.flow) || block.grantType) delete kept.flow;
  const merged = { ...kept, ...block };
  for (const group of ['credentials', 'resourceOwner']) {
    const [rest, own] = [kept[group], block[group]];
    if (isRecord(rest) && isRecord(own)) merged[group] = { ...rest, ...own };
  }
  return merged;
}
