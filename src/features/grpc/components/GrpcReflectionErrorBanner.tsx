import { isElectron } from '@/lib/shared/platform';

const TLS_ERROR = /certificate|self.?signed|unable to (get|verify)|\btls\b|\bssl\b/i;

/** Reflection failed: the reason plus the most likely fix (CA, desktop app, or upload). */
export function GrpcReflectionErrorBanner({ error }: { error: string | undefined }) {
  return (
    <div className="mx-3 mt-3 rounded-sp-card bg-danger/10 px-3 py-2 text-sp-12 text-sp-text">
      <span className="min-w-0 break-words">
        Reflection failed: {error || 'Could not reach the gRPC server.'}
        {TLS_ERROR.test(error ?? '') && (
          <span className="mt-1 block">
            If the server uses a self-signed or private certificate, add its CA in Settings,
            Certificates.
          </span>
        )}
        {!isElectron() && (
          <span className="mt-1 block">
            The web app reaches gRPC-Web and Connect servers. A native gRPC (HTTP/2-only) server
            needs the Restura desktop app or an uploaded .proto.
          </span>
        )}
      </span>
    </div>
  );
}
