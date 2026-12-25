import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { GrpcReflectionClient } from '@/features/grpc/lib/grpcReflection';
import { validateGrpcUrl } from '@/features/grpc/lib/grpcValidation';
import { expiringLogin } from '@/lib/shared/connectLogin';
import { resolveGrpcReflectionConnect } from '@/lib/shared/connectSpec';
import type {
  GrpcRequest,
  ReflectionMethodInfo,
  ReflectionResult,
  ReflectionServiceInfo,
} from '@/types';

const AUTO_DISCOVER_DEBOUNCE_MS = 1500;

export interface UseGrpcReflectionOptions {
  /** The gRPC server URL (raw, before env-var resolution). */
  url: string | undefined;
  /**
   * Whether to auto-discover when the URL changes. Defaults to true. Disable
   * for tests or when the parent isn't ready (e.g. no active request).
   */
  autoDiscover?: boolean;
  /**
   * Apply parent-side effects when a service is selected (e.g. update the
   * request store and run field validators). The hook also tracks the
   * selection internally for its own UI. `auto` is true when auto-discovery
   * made the selection rather than the user.
   */
  onServiceSelected?: (service: ReflectionServiceInfo, auto?: boolean) => void;
  /**
   * Apply parent-side effects when a method is selected (e.g. update the
   * request store with method/methodType/template and validate). The parent
   * owns template generation because it also has to push the result into
   * the request store and call the message validator.
   */
  onMethodSelected?: (method: ReflectionMethodInfo, auto?: boolean) => void;
  /**
   * Selection persisted in the request store. Auto-discovery restores this
   * selection when it exists in the discovered list (falling back to the
   * first service/method), so a remount doesn't reset the user's choice.
   */
  currentServiceName?: string;
  currentMethodName?: string;
  /**
   * The request being edited. Reflection sends its enabled metadata + auth
   * (#887), read at discovery time so editing metadata doesn't re-trigger
   * auto-discovery.
   */
  request?: GrpcRequest;
  /**
   * Identity of what the discovery is for (the active tab id). A discovery
   * that resolves after this changed is dropped, so a slow server can never
   * write its services into the tab the user switched to.
   */
  scopeKey?: string | undefined;
}

export interface UseGrpcReflectionResult {
  /** Most recent discovery result (success or error), or null before any attempt. */
  result: ReflectionResult | null;
  /** Currently selected service from the discovery result. */
  selectedService: ReflectionServiceInfo | null;
  /** Currently selected method from the selected service. */
  selectedMethod: ReflectionMethodInfo | null;
  /** True while a discovery request is in flight. */
  loading: boolean;
  /** Whether the schema details panel is expanded. */
  showSchema: boolean;
  setShowSchema: (next: boolean) => void;
  /** Programmatically select a service (also clears the method selection). */
  selectService: (service: ReflectionServiceInfo) => void;
  /** Programmatically select a method on the current service. */
  selectMethod: (method: ReflectionMethodInfo) => void;
  /**
   * Trigger discovery against the current URL. `silent` suppresses toasts and
   * skips clearing existing selections — used for the auto-discover path.
   */
  discover: (silent?: boolean) => Promise<void>;
}

/**
 * Whether the request would attach its own credentials to a reflection call:
 * a configured auth, or any enabled metadata (which may carry a token). Used
 * to keep the typing-pause auto-discovery from sending them to a half-typed
 * host (G-15e) — those requests need an explicit Discover click.
 */
export function requestCarriesCredentials(request: GrpcRequest | undefined): boolean {
  if (!request) return false;
  if (request.auth && request.auth.type !== 'none') return true;
  return (request.metadata ?? []).some((m) => m.enabled !== false && m.key.trim() !== '');
}

/** Identity of one discovery attempt: the tab scope plus the raw URL. */
function attemptKey(scope: string | undefined, rawUrl: string): string {
  return `${scope ?? ''}\u0000${rawUrl}`;
}

/**
 * Encapsulates gRPC server reflection state: discovery, selection, schema
 * panel toggle, and the debounced auto-discovery effect that fires when the
 * URL changes. Parents pass `onServiceSelected` / `onMethodSelected` to apply
 * any external side effects (request-store updates, field validation,
 * template generation) when the user picks something from a discovered list.
 *
 * Behaviour preserved from the original GrpcRequestBuilder inline implementation:
 *  - When discovery succeeds and finds at least one service, the store's
 *    persisted selection is restored when still present, otherwise the first
 *    service (and its first method) auto-selects to populate the form.
 *  - When discovery fails, a toast surfaces the error unless `silent`.
 *  - When the URL is invalid or empty, auto-discovery is a no-op.
 *  - Auto-discovery is skipped if the most recent attempt already targeted
 *    the same URL for the same tab scope — prevents thrashing when the parent
 *    re-renders.
 */
export function useGrpcReflection(options: UseGrpcReflectionOptions): UseGrpcReflectionResult {
  const {
    url,
    autoDiscover = true,
    onServiceSelected,
    onMethodSelected,
    currentServiceName,
    currentMethodName,
    request,
    scopeKey,
  } = options;
  // Latest-value ref: the request changes on every metadata keystroke, and
  // `discover` (an auto-discover effect dep) must not churn with it.
  const requestRef = useRef(request);
  useEffect(() => {
    requestRef.current = request;
  }, [request]);
  // Latest scope + a per-call sequence number: only the newest discovery for
  // the still-current scope may apply its result.
  const scopeKeyRef = useRef(scopeKey);
  useEffect(() => {
    scopeKeyRef.current = scopeKey;
  }, [scopeKey]);
  const discoverSeqRef = useRef(0);

  const [result, setResult] = useState<ReflectionResult | null>(null);
  const [selectedService, setSelectedService] = useState<ReflectionServiceInfo | null>(null);
  const [selectedMethod, setSelectedMethod] = useState<ReflectionMethodInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [showSchema, setShowSchema] = useState(false);
  // Tab scope + raw URL of the most recent discovery attempt (success or
  // failure). The auto-discover effect compares against this — not
  // result.serverUrl, which reports the resolved/normalized URL the client
  // actually contacted and would mismatch raw URLs containing {{vars}} or a
  // trailing slash, re-firing discovery every debounce tick. The scope is part
  // of the key: an attempt dropped as stale after a tab switch must not
  // suppress discovery for the now-active tab with the same URL.
  const lastAttemptedKeyRef = useRef<string | null>(null);

  const selectService = useCallback(
    (service: ReflectionServiceInfo, auto = false) => {
      setSelectedService(service);
      setSelectedMethod(null);
      onServiceSelected?.(service, auto);
    },
    [onServiceSelected]
  );

  const selectMethod = useCallback(
    (method: ReflectionMethodInfo, auto = false) => {
      setSelectedMethod(method);
      onMethodSelected?.(method, auto);
    },
    [onMethodSelected]
  );

  const discover = useCallback(
    async (silent = false) => {
      const rawUrl = url ?? '';
      if (!rawUrl) {
        if (!silent) {
          toast.error('URL required', {
            description: 'Please enter a gRPC server URL before discovering services',
          });
        }
        return;
      }

      const urlValidation = validateGrpcUrl(rawUrl);
      if (!urlValidation.valid) {
        if (!silent) {
          toast.error('Invalid URL', { description: urlValidation.error });
        }
        return;
      }

      // Silent (auto) discovery never carries the request's credentials: a URL
      // still being typed would receive them. Require an explicit Discover.
      if (silent && requestCarriesCredentials(requestRef.current)) return;

      const scope = scopeKeyRef.current;
      lastAttemptedKeyRef.current = attemptKey(scope, rawUrl);
      const seq = ++discoverSeqRef.current;
      const isStale = () => seq !== discoverSeqRef.current || scopeKeyRef.current !== scope;
      setLoading(true);
      if (!silent) {
        setResult(null);
        setSelectedService(null);
        setSelectedMethod(null);
      }

      try {
        // Auto-discovery is a bare URL probe; only an explicit Discover
        // attaches the request's metadata / auth.
        const sent = silent ? undefined : requestRef.current;
        const refused = sent && (await expiringLogin({ requestId: sent.id, auth: sent.auth })?.());
        if (isStale()) return;
        const spec =
          refused ?? resolveGrpcReflectionConnect(rawUrl, sent, { inheritAuth: !silent });
        if (!spec.ok) {
          setResult({
            success: false,
            services: [],
            error: spec.error,
            serverUrl: rawUrl,
            timestamp: Date.now(),
          });
          if (!silent) toast.error('Discovery refused', { description: spec.error });
          return;
        }
        const client = new GrpcReflectionClient(spec.url, undefined, spec.credentials);
        const discoveryResult = await client.discoverServices();
        if (isStale()) return;

        if (discoveryResult.success) {
          setResult(discoveryResult);
          if (discoveryResult.services.length === 0) {
            if (!silent) {
              toast.warning('No services found', {
                description: 'The server has reflection enabled but no services were discovered',
              });
            }
          } else {
            if (!silent) {
              toast.success('Services discovered', {
                description: `Found ${discoveryResult.services.length} service(s) with ${discoveryResult.services.reduce(
                  (sum, s) => sum + s.methods.length,
                  0
                )} method(s)`,
              });
            }
            // Restore the store's persisted selection when the discovered
            // list still contains it (e.g. re-discovery after a remount);
            // fall back to the first service/method otherwise.
            const targetService =
              discoveryResult.services.find((s) => s.fullName === currentServiceName) ??
              discoveryResult.services[0];
            if (targetService) {
              selectService(targetService, silent);
              const targetMethod =
                targetService.methods.find((m) => m.name === currentMethodName) ??
                targetService.methods[0];
              if (targetMethod) {
                selectMethod(targetMethod, silent);
              }
            }
          }
        } else {
          // Record the failure even on the silent auto-discover path so the
          // persistent reflection banner shows *why* (e.g. a TLS / certificate
          // error) instead of nothing. (Re-fire suppression for the same URL
          // is handled by lastAttemptedKeyRef, set before the attempt.)
          // The toast stays manual-only to avoid spam while the user types.
          setResult({
            success: false,
            services: [],
            error: discoveryResult.error,
            serverUrl: rawUrl,
            timestamp: Date.now(),
          });
          if (!silent) {
            toast.error('Discovery failed', {
              description: discoveryResult.error || 'Failed to discover services via reflection',
            });
          }
        }
      } catch (error) {
        if (isStale()) return;
        const errorMessage = error instanceof Error ? error.message : 'Unknown error occurred';
        setResult({
          success: false,
          services: [],
          error: errorMessage,
          serverUrl: rawUrl,
          timestamp: Date.now(),
        });
        if (!silent) {
          toast.error('Discovery failed', { description: errorMessage });
        }
      } finally {
        // An older call must not clear the spinner of the newer one in flight.
        if (seq === discoverSeqRef.current) setLoading(false);
      }
    },
    [url, selectService, selectMethod, currentServiceName, currentMethodName]
  );

  // Debounced auto-discovery on URL change. We compare against the last
  // attempted URL to skip re-running for the same URL when other deps change
  // (e.g. the parent re-renders).
  useEffect(() => {
    if (!autoDiscover) return;
    const rawUrl = url ?? '';
    if (!rawUrl) return;
    const { valid } = validateGrpcUrl(rawUrl);
    if (!valid) return;

    const timer = setTimeout(() => {
      if (lastAttemptedKeyRef.current !== attemptKey(scopeKey, rawUrl)) {
        void discover(true);
      }
    }, AUTO_DISCOVER_DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [url, autoDiscover, discover, scopeKey]);

  return {
    result,
    selectedService,
    selectedMethod,
    loading,
    showSchema,
    setShowSchema,
    selectService,
    selectMethod,
    discover,
  };
}
