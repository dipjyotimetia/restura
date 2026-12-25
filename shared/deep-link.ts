import { validateURL } from './protocol/url-validation';
import {
  isAllowedShareApiOrigin,
  SHARE_ID_PATTERN,
  SHARE_KEY_PATTERN,
  type ShareLinkParts,
} from './share/url';

export const DEEP_LINK_IMPORT_FORMATS = [
  'postman',
  'insomnia',
  'openapi',
  'opencollection',
  'hoppscotch',
  'bruno',
  'http',
] as const;
export type DeepLinkImportFormat = (typeof DEEP_LINK_IMPORT_FORMATS)[number];
export const DEEP_LINK_SETTINGS_SECTIONS = [
  'general',
  'appearance',
  'requests',
  'proxy',
  'certificates',
  'security',
  'secrets',
  'ai',
  'data',
  'updates',
  'shortcuts',
  'about',
] as const;
export type DeepLinkSettingsSection = (typeof DEEP_LINK_SETTINGS_SECTIONS)[number];
export type DeepLinkAction =
  | { kind: 'import'; url: string; format?: DeepLinkImportFormat }
  | { kind: 'environment'; id: string }
  | { kind: 'collection'; id: string }
  | { kind: 'request'; id: string }
  | { kind: 'settings'; section: DeepLinkSettingsSection }
  /**
   * Encrypted share link (ADR 0047). The key is a query param because a
   * deep link with a fragment is refused; the renderer still gates it
   * behind the import review dialog. Never log this payload.
   */
  | ({ kind: 'share' } & ShareLinkParts)
  /** A restura:// link that says nothing Restura understands; only told to the user. */
  | { kind: 'unreadable' };
/**
 * Delivery envelope main sends to the renderer. `deliveryId` names this one
 * delivery (dedupe + acknowledgement); it must never reuse `id`, which the
 * collection, environment, request and share kinds carry as their target.
 */
export type DeepLinkPayload = DeepLinkAction & { deliveryId: string };

function single(params: URLSearchParams, key: string): string | null {
  const [value, ...others] = params.getAll(key);
  return value !== undefined && others.length === 0 ? value : null;
}
function only(params: URLSearchParams, allowed: readonly string[]): boolean {
  return [...params.keys()].every((key) => allowed.includes(key));
}
function validId(value: string | null): value is string {
  return value !== null && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

/** Parse the public deep-link contract before it crosses into renderer state. */
export function parseDeepLink(url: string): DeepLinkAction | null {
  if (url.length === 0 || url.length > 4096) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'restura:' || parsed.username || parsed.password || parsed.hash)
      return null;
    switch (parsed.hostname) {
      case 'import': {
        if (!only(parsed.searchParams, ['url', 'format'])) return null;
        const source = single(parsed.searchParams, 'url');
        const format = single(parsed.searchParams, 'format');
        if (
          !source ||
          (format !== null && !DEEP_LINK_IMPORT_FORMATS.includes(format as DeepLinkImportFormat))
        )
          return null;
        const valid = validateURL(source, {
          allowedSchemes: ['http:', 'https:'],
          allowPrivateIPs: false,
          allowLocalhost: false,
        });
        if (!valid.valid) return null;
        const sourceUrl = new URL(source);
        if (sourceUrl.username || sourceUrl.password) return null;
        return {
          kind: 'import',
          url: source,
          ...(format ? { format: format as DeepLinkImportFormat } : {}),
        };
      }
      case 'environment':
      case 'collection':
      case 'request': {
        if (!only(parsed.searchParams, ['id'])) return null;
        const id = single(parsed.searchParams, 'id');
        return validId(id) ? { kind: parsed.hostname, id } : null;
      }
      case 'share': {
        if (!only(parsed.searchParams, ['origin', 'a', 'id', 'k'])) return null;
        const origin = single(parsed.searchParams, 'origin');
        const hasApi = parsed.searchParams.has('a');
        const api = hasApi ? single(parsed.searchParams, 'a') : undefined;
        if (hasApi && (!api || !isAllowedShareApiOrigin(api))) return null;
        const id = single(parsed.searchParams, 'id');
        const key = single(parsed.searchParams, 'k');
        if (!origin || !id || !key || !SHARE_ID_PATTERN.test(id) || !SHARE_KEY_PATTERN.test(key))
          return null;
        const valid = validateURL(origin, {
          allowedSchemes: ['https:'],
          allowPrivateIPs: false,
          allowLocalhost: false,
        });
        if (!valid.valid) return null;
        const originUrl = new URL(origin);
        if (originUrl.username || originUrl.password || originUrl.origin !== origin) return null;
        return {
          kind: 'share',
          origin,
          ...(api && api !== origin ? { api } : {}),
          id,
          key,
        };
      }
      case 'settings': {
        if (!only(parsed.searchParams, ['section'])) return null;
        const section = single(parsed.searchParams, 'section');
        return section !== null &&
          DEEP_LINK_SETTINGS_SECTIONS.includes(section as DeepLinkSettingsSection)
          ? { kind: 'settings', section: section as DeepLinkSettingsSection }
          : null;
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}
