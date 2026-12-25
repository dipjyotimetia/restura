import { DesktopOnlyBadge } from '@/components/shared/DesktopOnlyBadge';
import {
  HelpTip,
  Segmented,
  type SegmentedOption,
  TextField,
  ToggleField,
} from '@/components/ui/spatial';
import { useNumberDraft, wholeNumber } from '@/hooks/useNumberDraft';
import { isElectron } from '@/lib/shared/platform';
import type { GrpcWireProtocol } from '@/types';

type WireChoice = GrpcWireProtocol | 'auto';

interface GrpcSettingsPanelProps {
  retryMaxAttempts: number;
  retryDelayMs: number;
  useCompression: boolean;
  onRetryMaxAttemptsChange: (value: number) => void;
  onRetryDelayMsChange: (value: number) => void;
  onUseCompressionChange: (value: boolean) => void;
  /** Persisted per-request wire protocol; undefined = auto. */
  wireProtocol?: GrpcWireProtocol | undefined;
  onWireProtocolChange?: (value: GrpcWireProtocol | undefined) => void;
}

// Native gRPC needs HTTP/2 trailers (desktop only); connect-node has no
// grpc-web-text, so that mode is web/self-host only.
const DESKTOP_WIRE_OPTIONS: ReadonlyArray<SegmentedOption<WireChoice>> = [
  { value: 'auto', label: 'Auto' },
  { value: 'grpc', label: 'gRPC' },
  { value: 'grpc-web', label: 'gRPC-Web' },
  { value: 'connect', label: 'Connect' },
];
const WEB_WIRE_OPTIONS: ReadonlyArray<SegmentedOption<WireChoice>> = [
  { value: 'auto', label: 'Auto' },
  { value: 'grpc-web', label: 'gRPC-Web' },
  { value: 'grpc-web-text', label: 'gRPC-Web text' },
  { value: 'connect', label: 'Connect' },
];

/** What the choices do on this platform; shown beside the label. */
const wireHelp = (desktop: boolean) =>
  desktop
    ? 'Auto uses native gRPC over HTTP/2 and falls back to Connect when the server rejects it. gRPC never falls back. gRPC-Web needs a loaded schema.'
    : 'Auto uses Connect, which needs no schema but only does unary calls. gRPC-Web and gRPC-Web text need a loaded schema.';

/** A saved choice this platform can't send with. */
function wireProblem(wire: WireChoice, desktop: boolean): string | null {
  if (wire === 'grpc' && !desktop)
    return 'Native gRPC needs the desktop app. Choose gRPC-Web or Connect here.';
  if (wire === 'grpc-web-text' && desktop) return 'gRPC-Web text works in the web app only.';
  return null;
}

/**
 * Settings tab body for the gRPC builder: wire protocol, retries and gzip
 * compression. Pure leaf: the values live in the parent.
 */
export function GrpcSettingsPanel({
  retryMaxAttempts,
  retryDelayMs,
  useCompression,
  onRetryMaxAttemptsChange,
  onRetryDelayMsChange,
  onUseCompressionChange,
  wireProtocol,
  onWireProtocolChange,
}: GrpcSettingsPanelProps) {
  const desktop = isElectron();
  const attemptsInput = useNumberDraft(
    retryMaxAttempts,
    onRetryMaxAttemptsChange,
    wholeNumber(1, 10)
  );
  const delayInput = useNumberDraft(retryDelayMs, onRetryDelayMsChange, wholeNumber(0));
  const wire: WireChoice = wireProtocol ?? 'auto';
  const problem = wireProblem(wire, desktop);
  return (
    <div className="max-w-sm space-y-5">
      {onWireProtocolChange && (
        <div className="space-y-1.5">
          <div className="flex items-center gap-1">
            <span className="sp-label">Protocol</span>
            <HelpTip label="protocol">{wireHelp(desktop)}</HelpTip>
          </div>
          <Segmented<WireChoice>
            size="sm"
            options={desktop ? DESKTOP_WIRE_OPTIONS : WEB_WIRE_OPTIONS}
            value={wire}
            onChange={(v) => onWireProtocolChange(v === 'auto' ? undefined : v)}
            ariaLabel="gRPC wire protocol"
          />
          {problem && (
            <p role="alert" className="text-sp-12 text-warning">
              {problem}
            </p>
          )}
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="grpc-retry-max-attempts" className="sp-label">
            Max attempts
          </label>
          <TextField
            id="grpc-retry-max-attempts"
            mono
            size="sm"
            type="number"
            min={1}
            max={10}
            {...attemptsInput}
            aria-label="Max retry attempts"
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="grpc-retry-delay-ms" className="sp-label">
            Retry delay (ms)
          </label>
          <TextField
            id="grpc-retry-delay-ms"
            mono
            size="sm"
            type="number"
            min={0}
            step={500}
            {...delayInput}
            aria-label="Retry delay in milliseconds"
          />
        </div>
      </div>
      <div className="flex items-center gap-2 text-sp-13 text-sp-text">
        <ToggleField
          checked={desktop && useCompression}
          onChange={onUseCompressionChange}
          disabled={!desktop}
          ariaLabel="Send gzip-compressed requests"
        />
        <span aria-hidden="true">Compress requests with gzip</span>
        <DesktopOnlyBadge title="Compressed gRPC requests need the Restura desktop app." />
      </div>
    </div>
  );
}

export default GrpcSettingsPanel;
