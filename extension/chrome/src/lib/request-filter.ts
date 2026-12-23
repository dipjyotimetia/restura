import type { CapturedExchange, CapturedProtocol } from '@shared/capture/types';

/** CDP resource types that load a page rather than call an API. */
const PAGE_ASSETS = new Set([
  'cspviolationreport',
  'font',
  'image',
  'manifest',
  'media',
  'ping',
  'preflight',
  'script',
  'stylesheet',
  'texttrack',
]);

export interface RequestFilter {
  /** Part of the URL, any case. */
  url: string;
  protocol: CapturedProtocol | 'all';
  hideAssets: boolean;
}

export function filterExchanges(
  exchanges: readonly CapturedExchange[],
  { url, protocol, hideAssets }: RequestFilter
): CapturedExchange[] {
  const needle = url.trim().toLowerCase();
  return exchanges.filter(
    (ex) =>
      (protocol === 'all' || ex.protocol === protocol) &&
      (needle === '' || ex.url.toLowerCase().includes(needle)) &&
      !(hideAssets && ex.protocol === 'rest' && PAGE_ASSETS.has(ex.resourceType ?? ''))
  );
}
