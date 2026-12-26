import type { GrpcRequest } from '@/types';

export type GrpcSubTab =
  'message' | 'metadata' | 'auth' | 'settings' | 'scripts' | 'streaming' | 'web-stream';

export interface GrpcSubTabItem {
  value: GrpcSubTab;
  label: string;
  count?: number;
  dot?: boolean;
  title?: string;
}

/**
 * The gRPC builder's tabs. Canonical order: payload, metadata, auth, scripts,
 * settings; then the stream tabs, present only while they have something to show.
 */
export function grpcSubTabs(
  request: GrpcRequest | null | undefined,
  usesAuth: boolean,
  stream: { count: number; dropped: number }
): GrpcSubTabItem[] {
  const metadataCount = request?.metadata.filter((m) => m.enabled).length ?? 0;
  const hasScripts = !!request?.preRequestScript?.trim() || !!request?.testScript?.trim();
  const tabs: GrpcSubTabItem[] = [
    { value: 'message', label: 'Message' },
    {
      value: 'metadata',
      label: 'Metadata',
      ...(metadataCount > 0 ? { count: metadataCount } : {}),
    },
    {
      value: 'auth',
      label: 'Auth',
      ...(usesAuth ? { dot: true, title: 'Uses auth' } : {}),
    },
    {
      value: 'scripts',
      label: 'Scripts',
      ...(hasScripts ? { dot: true, title: 'Has scripts' } : {}),
    },
    { value: 'settings', label: 'Settings' },
  ];
  if (stream.count > 0 || stream.dropped > 0) {
    tabs.push({ value: 'streaming', label: 'Stream', count: stream.count });
  }
  if (request?.methodType && request.methodType !== 'unary') {
    tabs.push({ value: 'web-stream', label: 'Web stream' });
  }
  return tabs;
}
