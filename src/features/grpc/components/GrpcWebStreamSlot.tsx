import { cn } from '@/lib/shared/utils';
import type { GrpcRequest } from '@/types';
import type { GrpcSchemaRunOptions } from '../lib/grpcSchemaSnapshot';
import { GrpcStreamingPanel } from './GrpcStreamingPanel';

interface GrpcWebStreamSlotProps {
  request: GrpcRequest;
  hidden: boolean;
  runOptions: GrpcSchemaRunOptions;
  descriptors: string[] | undefined;
}

/**
 * Hosts the Web stream panel outside SubTabPanel (which remounts on every
 * sub-tab switch). It stays mounted but hidden on other sub-tabs, so switching
 * sub-tabs neither cancels the stream nor drops its log. The caller keys it by
 * the gRPC tab so one tab's stream never bleeds into another.
 */
export function GrpcWebStreamSlot({
  request,
  hidden,
  runOptions,
  descriptors,
}: GrpcWebStreamSlotProps) {
  return (
    <div className={cn('flex-1 min-h-0 overflow-auto', hidden && 'hidden')}>
      <GrpcStreamingPanel
        request={request}
        {...(runOptions.protoContent ? { protoContent: runOptions.protoContent } : {})}
        {...(runOptions.protoFileName ? { protoFileName: runOptions.protoFileName } : {})}
        descriptors={descriptors}
      />
    </div>
  );
}
