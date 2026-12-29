import { isRecord } from '../object-keys';
import type { AuthConfig } from '../types';
import { withTextScalars } from './spec-body';

type OAuth2 = NonNullable<AuthConfig['oauth2']>;

/**
 * OpenCollection `oauth2` block → internal settings. Two shapes are read:
 * Restura's own export, which has the internal names flat on the block, and the
 * schema's `flow` / `accessTokenUrl` / `credentials`, which other tools write.
 * A flat field wins: it is what an edit in Restura adds to a file of the schema's shape.
 * A blank one does not: a save without secrets writes it beside the schema's field,
 * which may be filled in again by hand.
 */
export function oauth2ToInternal(auth: object): OAuth2 {
  const a = withTextScalars(auth);
  const spec = specFields(a);
  const oauth2 = flatFields({ ...a, ...overlay(a, spec) });
  const grantType = isGrantType(a.grantType) ? a.grantType : spec.grantType;
  if (grantType) oauth2.grantType = grantType;
  for (const key of ADDED_TEXT_FIELDS) {
    const value = a[key] || spec[key] || a[key];
    if (typeof value === 'string') oauth2[key] = value;
  }
  const expiresAt = typeof a.expiresAt === 'string' && a.expiresAt ? Number(a.expiresAt) : NaN;
  if (Number.isFinite(expiresAt) && !isSuppliedToken(oauth2)) oauth2.expiresAt = expiresAt;
  if (Array.isArray(a.scopes) && a.scopes.every((scope) => typeof scope === 'string')) {
    oauth2.scopes = a.scopes;
  }
  return oauth2;
}

/**
 * The same block as versions up to 1.33 read it. A collection imported then has
 * only these fields, and its unedited auth must not count as edited: the rebuilt
 * block would lose the others from the cached document.
 */
export function oauth2ToInternalBefore134(auth: object): OAuth2 {
  return flatFields(withTextScalars(auth));
}

/**
 * A token that a variable supplies at run time, with nothing to refresh it. An
 * expiry beside it was that of a token stored earlier, and `restura run` would
 * replace the supplied one for it, so it is neither written nor read. A keychain
 * placeholder does stand for a stored token.
 */
export function isSuppliedToken(oauth2: { accessToken?: unknown; refreshToken?: unknown }) {
  const { accessToken, refreshToken } = oauth2;
  return (
    typeof accessToken === 'string' &&
    accessToken.includes('{{') &&
    !STORED_SECRET.test(accessToken) &&
    (!refreshToken || STORED_SECRET.test(String(refreshToken)))
  );
}

const STORED_SECRET = /^\{\{(?:handle|external):/;

/** Where the schema has a setting that Restura writes flat; a group is a nested object. */
const SPEC_FIELD_OF: ReadonlyArray<[flat: string, field: string, group?: string]> = [
  ['clientId', 'clientId', 'credentials'],
  ['clientSecret', 'clientSecret', 'credentials'],
  ['tokenUrl', 'accessTokenUrl'],
  ['redirectUri', 'callbackUrl'],
  ['username', 'username', 'resourceOwner'],
  ['password', 'password', 'resourceOwner'],
];

/**
 * The `onDisk` block without the schema fields whose setting is blank in `edited`,
 * so that they do not bring back what an edit cleared or a save left out. One that
 * is blank there too says the same as `edited`, and stays.
 */
export function withoutBlankedSpecFields(
  onDisk: Record<string, unknown>,
  edited: Record<string, unknown>
): Record<string, unknown> {
  const result = { ...onDisk };
  for (const [flat, field, group] of SPEC_FIELD_OF) {
    const holder = group ? result[group] : result;
    if (edited[flat] || !isRecord(holder) || holder[field] === '') continue;
    const { [field]: _blanked, ...rest } = holder;
    if (group) result[group] = rest;
    else delete result[field];
  }
  return result;
}

/** The schema's values for the settings that `a` leaves out or blank. */
function overlay(a: Record<string, unknown>, spec: Partial<OAuth2>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(spec).filter(([key]) => !a[key]));
}

const ADDED_TEXT_FIELDS = [
  'refreshToken',
  'deviceAuthorizationUrl',
  'redirectUri',
  'issuer',
  'username',
  'password',
] as const;

/** The keys of an exported block whose settings all come from {@link oauth2ToInternalBefore134}. */
export const OAUTH2_KEYS_BEFORE_134: ReadonlySet<string> = new Set([
  'type',
  'accessToken',
  'tokenType',
  'clientId',
  'clientSecret',
  'clientAuthentication',
  'tokenUrl',
  'authorizationUrl',
  'scope',
]);

function flatFields(a: Record<string, unknown>): OAuth2 {
  return {
    accessToken: typeof a.accessToken === 'string' ? a.accessToken : '',
    ...(typeof a.tokenType === 'string' ? { tokenType: a.tokenType } : {}),
    ...(typeof a.clientId === 'string' ? { clientId: a.clientId } : {}),
    ...(typeof a.clientSecret === 'string' ? { clientSecret: a.clientSecret } : {}),
    ...(a.clientAuthentication === 'basic' || a.clientAuthentication === 'body'
      ? { clientAuthentication: a.clientAuthentication }
      : {}),
    ...(typeof a.tokenUrl === 'string' ? { tokenUrl: a.tokenUrl } : {}),
    ...(typeof a.authorizationUrl === 'string' ? { authorizationUrl: a.authorizationUrl } : {}),
    ...(typeof a.scope === 'string' ? { scope: a.scope } : {}),
  };
}

/** The schema's `flow` names. Restura has no implicit grant, so that one stays unset. */
const GRANT_OF_FLOW = new Map<unknown, OAuth2['grantType']>([
  ['client_credentials', 'client_credentials'],
  ['resource_owner_password_credentials', 'password'],
  ['authorization_code', 'authorization_code'],
]);

/** The schema's fields under Restura's names. */
function specFields(a: Record<string, unknown>): Partial<OAuth2> {
  const credentials = isRecord(a.credentials) ? withTextScalars(a.credentials) : {};
  const owner = isRecord(a.resourceOwner) ? withTextScalars(a.resourceOwner) : {};
  const { placement } = credentials;
  return present({
    grantType: GRANT_OF_FLOW.get(a.flow),
    clientId: credentials.clientId,
    clientSecret: credentials.clientSecret,
    clientAuthentication:
      placement === 'basic_auth_header' ? 'basic' : placement === 'body' ? 'body' : undefined,
    tokenUrl: a.accessTokenUrl,
    redirectUri: a.callbackUrl,
    username: owner.username,
    password: owner.password,
  }) as Partial<OAuth2>;
}

function present(map: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(map).filter(([, value]) => value !== undefined));
}

const GRANT_TYPES = new Set<unknown>([
  'authorization_code',
  'client_credentials',
  'password',
  'device_code',
]);

function isGrantType(value: unknown): value is NonNullable<OAuth2['grantType']> {
  return GRANT_TYPES.has(value);
}
