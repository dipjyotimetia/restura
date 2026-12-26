import { DesktopOnlyBadge } from '@/components/shared/DesktopOnlyBadge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { TextField } from '@/components/ui/spatial';
import { isElectron } from '@/lib/shared/platform';
import { cn } from '@/lib/shared/utils';
import type { ReflectionMethodInfo, ReflectionServiceInfo } from '@/types';
import { GRPC_DESKTOP_ONLY_HINT } from './GrpcMethodContext';

interface FieldValidation {
  valid: boolean;
  error?: string | undefined;
}

interface GrpcMethodSelectorProps {
  /** Reflection-discovered services. Empty/undefined → fall back to free-text inputs. */
  services: ReflectionServiceInfo[] | undefined;
  selectedService: ReflectionServiceInfo | null;
  selectedMethod: ReflectionMethodInfo | null;
  /** Free-text values (used when reflection isn't available). */
  serviceValue: string;
  methodValue: string;
  serviceValidation: FieldValidation;
  methodValidation: FieldValidation;
  onSelectService: (service: ReflectionServiceInfo) => void;
  onSelectMethod: (method: ReflectionMethodInfo) => void;
  onServiceTextChange: (value: string) => void;
  onMethodTextChange: (value: string) => void;
}

const streamingLabel = (method: ReflectionMethodInfo): string | null => {
  if (method.clientStreaming && method.serverStreaming) return 'bidirectional';
  if (method.serverStreaming) return 'server streaming';
  if (method.clientStreaming) return 'client streaming';
  return null;
};

/**
 * Client-streaming and bidi rely on a duplex channel that the Cloudflare
 * Worker's HTTP/1 transport can't expose. Surface a clear hint in the picker
 * so users know the method is only callable from the desktop app.
 *
 * Server-streaming alone works fine through the Worker (server-sent frames
 * map onto a single chunked HTTP response), so it stays available on web.
 */
const requiresDesktop = (method: ReflectionMethodInfo): boolean =>
  method.clientStreaming === true && !isElectron();

/**
 * Service + method dropdowns for the gRPC request builder.
 *
 * When reflection has discovered services, shows two dependent <Select>s
 * (service → method). Otherwise, falls back to free-text Spatial TextFields
 * so the user can type a service/method that isn't reflectable.
 */
export function GrpcMethodSelector({
  services,
  selectedService,
  selectedMethod,
  serviceValue,
  methodValue,
  serviceValidation,
  methodValidation,
  onSelectService,
  onSelectMethod,
  onServiceTextChange,
  onMethodTextChange,
}: GrpcMethodSelectorProps) {
  const reflectionServices = services?.filter((s) => s.fullName) ?? [];
  const hasReflectionServices = reflectionServices.length > 0;
  const reflectionMethods = selectedService?.methods.filter((m) => m.name) ?? [];
  const hasReflectionMethods = reflectionMethods.length > 0;

  return (
    <>
      <div className="min-w-0 flex-1">
        {hasReflectionServices ? (
          <Select
            value={selectedService?.fullName || ''}
            onValueChange={(value) => {
              const service = reflectionServices.find((s) => s.fullName === value);
              if (service) onSelectService(service);
            }}
          >
            <SelectTrigger
              aria-label="gRPC service"
              className={cn(
                'h-8 w-full font-mono text-sp-12 bg-sp-surface-lo border-sp-line text-sp-text',
                !serviceValidation.valid && 'border-danger'
              )}
            >
              <SelectValue placeholder="Select service" />
            </SelectTrigger>
            <SelectContent>
              {reflectionServices.map((service) => (
                <SelectItem key={service.fullName} value={service.fullName}>
                  {service.fullName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <TextField
            mono
            value={serviceValue}
            onChange={(e) => onServiceTextChange(e.target.value)}
            placeholder="Service, e.g. greet.v1.GreetService"
            aria-label="gRPC service"
            aria-invalid={!serviceValidation.valid || undefined}
            className={cn('w-full', !serviceValidation.valid && 'border-danger')}
          />
        )}
        {!serviceValidation.valid && serviceValidation.error && (
          <p role="alert" className="mt-1 text-sp-11 text-danger">
            {serviceValidation.error}
          </p>
        )}
      </div>

      <div className="min-w-0 flex-1">
        {hasReflectionMethods ? (
          <Select
            value={selectedMethod?.name || ''}
            onValueChange={(value) => {
              const method = reflectionMethods.find((m) => m.name === value);
              if (method) onSelectMethod(method);
            }}
          >
            <SelectTrigger
              aria-label="gRPC method"
              className={cn(
                'h-8 w-full font-mono text-sp-12 bg-sp-surface-lo border-sp-line text-sp-text',
                !methodValidation.valid && 'border-danger'
              )}
            >
              <SelectValue placeholder="Select method" />
            </SelectTrigger>
            <SelectContent>
              {reflectionMethods.map((method) => {
                const label = streamingLabel(method);
                const desktopOnly = requiresDesktop(method);
                return (
                  <SelectItem key={method.name} value={method.name}>
                    {method.name}
                    {label && <span className="ml-2 text-sp-11 text-sp-muted">{label}</span>}
                    {desktopOnly && <DesktopOnlyBadge title={GRPC_DESKTOP_ONLY_HINT} />}
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
        ) : (
          <TextField
            mono
            value={methodValue}
            onChange={(e) => onMethodTextChange(e.target.value)}
            placeholder="Method, e.g. Greet"
            aria-label="gRPC method"
            aria-invalid={!methodValidation.valid || undefined}
            className={cn('w-full', !methodValidation.valid && 'border-danger')}
          />
        )}
        {!methodValidation.valid && methodValidation.error && (
          <p role="alert" className="mt-1 text-sp-11 text-danger">
            {methodValidation.error}
          </p>
        )}
      </div>
    </>
  );
}

export default GrpcMethodSelector;
