import { Stat } from '@/components/ui/spatial';
import { formatBytes, formatTime } from '@/lib/shared/utils';
import type { Response } from '@/types';

/** The numbers explain themselves ("251ms", "378 Bytes") when the pane is narrow. */
const NARROW_LABEL = '@max-[460px]:sr-only';

function alpnLabel(alpn?: 'h1.1' | 'h2' | 'h3'): string {
  if (alpn === 'h2') return 'HTTP/2';
  if (alpn === 'h3') return 'HTTP/3';
  if (alpn === 'h1.1') return 'HTTP/1.1';
  return '—';
}

/** Time, size and negotiated HTTP version, for the response header row. */
export function ResponseStats({
  response,
}: {
  response: Pick<Response, 'time' | 'size' | 'negotiatedAlpn'>;
}) {
  return (
    <>
      <Stat inline labelClassName={NARROW_LABEL} label="Time" value={formatTime(response.time)} />
      <Stat inline labelClassName={NARROW_LABEL} label="Size" value={formatBytes(response.size)} />
      {response.negotiatedAlpn && (
        <Stat
          inline
          className="@max-[460px]:hidden"
          label="HTTP"
          value={alpnLabel(response.negotiatedAlpn)}
        />
      )}
    </>
  );
}
