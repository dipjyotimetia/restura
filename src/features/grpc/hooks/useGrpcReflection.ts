import { useCallback, useEffect, useId, useRef } from 'react';
import { toast } from 'sonner';
import { useOptionalAnnouncer } from '@/components/shared/AriaLiveAnnouncer';
import { GrpcReflectionClient } from '@/features/grpc/lib/grpcReflection';
import { validateGrpcUrl } from '@/features/grpc/lib/grpcValidation';
import { createTabState } from '@/hooks/tabState';
import { expiringLogin } from '@/lib/shared/connectLogin';
import { resolveGrpcReflectionConnect } from '@/lib/shared/connectSpec';
import type {
  GrpcRequest,
  ReflectionMethodInfo,
  ReflectionResult,
  ReflectionServiceInfo,
} from '@/types';

const AUTO_DISCOVER_DEBOUNCE_MS = 1500;

interface TabDiscovery {
  result: ReflectionResult | null;
  selectedService: ReflectionServiceInfo | null;
  selectedMethod: ReflectionMethodInfo | null;
  showSchema: boolean;
  /** Number of the tab's newest discovery: only that one may apply its result. */
  run: number;
  loading: boolean;
}

const discoveries = createTabState<TabDiscovery>({
  result: null,
  selectedService: null,
  selectedMethod: null,
  showSchema: false,
  run: 0,
  loading: false,
});
let lastRun = 0;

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
   * Identity of what the discovery is for (the active tab id). Results are kept
   * per scope, and a discovery that resolves after this changed is dropped, so
   * one tab never shows or is given another's services.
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
function attemptKey(scope: string, rawUrl: string): string {
  return `${scope}\u0000${rawUrl}`;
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
  const ownScope = useId();
  const tabKey = scopeKey ?? ownScope;
  // The scope on screen; none once unmounted.
  const shownRef = useRef<string | null>(tabKey);
  useEffect(() => {
    shownRef.current = tabKey;
    return () => {
      shownRef.current = null;
    };
  }, [tabKey]);

  // The pickers show loaded services; only a screen reader has to be told.
  const announceSuccess = useOptionalAnnouncer()?.announceSuccess;
  const { value: discovery, set } = discoveries.use(tabKey);
  const patch = useCallback(
    (next: Partial<TabDiscovery>) => set((previous) => ({ ...previous, ...next })),
    [set]
  );
  const setShowSchema = useCallback((showSchema: boolean) => patch({ showSchema }), [patch]);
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
      patch({ selectedService: service, selectedMethod: null });
      onServiceSelected?.(service, auto);
    },
    [onServiceSelected, patch]
  );

  const selectMethod = useCallback(
    (method: ReflectionMethodInfo, auto = false) => {
      patch({ selectedMethod: method });
      onMethodSelected?.(method, auto);
    },
    [onMethodSelected, patch]
  );

  const discover = useCallback(
    async (silent = false) => {
      const rawUrl = url ?? '';
      if (!rawUrl) {
        if (!silent) {
          toast.error('URL required', {
            description: 'Enter the gRPC server URL first.',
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

      lastAttemptedKeyRef.current = attemptKey(tabKey, rawUrl);
      const run = ++lastRun;
      const isNewest = () => discoveries.get(tabKey).run === run;
      const isStale = () => !isNewest() || shownRef.current !== tabKey;
      const setResult = (result: ReflectionResult) => patch({ result });
      patch({
        run,
        loading: true,
        ...(silent ? {} : { result: null, selectedService: null, selectedMethod: null }),
      });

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
          if (!silent) toast.error('Services not loaded', { description: spec.error });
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
                description: 'The server supports reflection but lists no services.',
              });
            }
          } else {
            if (!silent) {
              announceSuccess?.('Services loaded');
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
            toast.error('Services not loaded', {
              description: discoveryResult.error || 'Could not load the services with reflection',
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
          toast.error('Services not loaded', { description: errorMessage });
        }
      } finally {
        // An older call must not clear the spinner of the newer one in flight.
        if (isNewest()) patch({ loading: false });
      }
    },
    [
      url,
      tabKey,
      patch,
      announceSuccess,
      selectService,
      selectMethod,
      currentServiceName,
      currentMethodName,
    ]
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
      if (lastAttemptedKeyRef.current !== attemptKey(tabKey, rawUrl)) {
        void discover(true);
      }
    }, AUTO_DISCOVER_DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [url, autoDiscover, discover, tabKey]);

  return {
    result: discovery.result,
    selectedService: discovery.selectedService,
    selectedMethod: discovery.selectedMethod,
    loading: discovery.loading,
    showSchema: discovery.showSchema,
    setShowSchema,
    selectService,
    selectMethod,
    discover,
  };
}
