import { Loader2, Radio } from 'lucide-react';
import { useCallback, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useOptionalAnnouncer } from '@/components/shared/AriaLiveAnnouncer';
import { withErrorBoundary } from '@/components/shared/ErrorBoundary';
import { KeyValueTable } from '@/components/shared/KeyValueTable';
import { markCancelledSend } from '@/components/shared/lib/cancelledSends';
import { TargetBarPortal } from '@/components/shared/TargetBarSlot';
import { useUnresolvedVariables } from '@/components/shared/UnresolvedVariablesChip';
import { Button } from '@/components/ui/button';
import { Floater, SubTabBar, SubTabPanel } from '@/components/ui/spatial';
import { AuthTab, HEADER_AUTH_GROUPS } from '@/features/auth/components/AuthTab';
import { useGrpcReflection } from '@/features/grpc/hooks/useGrpcReflection';
import { useGrpcSchemaDrift } from '@/features/grpc/hooks/useGrpcSchemaDrift';
import { useStreamMessageLog } from '@/features/grpc/hooks/useStreamMessageLog';
import { useTabStreamControls } from '@/features/grpc/hooks/useTabStreamControls';
import {
  createErrorResponse,
  describeGrpcAuthMetadata,
  GrpcClientError,
  getMethodTypeDescription,
} from '@/features/grpc/lib/grpcClient';
import { mirrorGrpcCallToConsole } from '@/features/grpc/lib/grpcConsoleMirror';
import { grpcDeadlineMs } from '@/features/grpc/lib/grpcDeadline';
import {
  generateProtoFromReflection,
  generateRequestTemplate,
  validateRequestAgainstSchema,
} from '@/features/grpc/lib/grpcReflection';
import { grpcRunOptionsFromRequest } from '@/features/grpc/lib/grpcSchemaSnapshot';
import { isAbortError, runUnaryWithRetry } from '@/features/grpc/lib/grpcUnaryRetry';
import {
  type GrpcValidationState,
  INITIAL_VALIDATION_STATE,
  validateGrpcMessage,
  validateGrpcUrl,
  validateMethodField,
  validateServiceField,
} from '@/features/grpc/lib/grpcValidation';
import { useSubTabWithViolationJump } from '@/features/grpc/lib/grpcViolationFocus';
import { canUseDescriptorSnapshot } from '@/features/grpc/lib/grpcWebClient';
import { uploadedDescriptors } from '@/features/grpc/lib/protoUpload';
import {
  mergeMethodPicker,
  servicesFromUploadedSchema,
} from '@/features/grpc/lib/uploadedServices';
import { useRequestRunner } from '@/features/registry/useRequestRunner';
import ScriptsEditor from '@/features/scripts/components/ScriptsEditor';
import { useSendShortcut } from '@/hooks/useSendShortcut';
import { useActiveRequest, useActiveTab } from '@/store/selectors';
import { useHistoryStore } from '@/store/useHistoryStore';
import { useRequestStore } from '@/store/useRequestStore';
import type {
  AuthConfig as AuthConfigType,
  GrpcMethodType,
  GrpcRequest,
  GrpcResponse,
  GrpcSchemaSnapshot,
  ReflectionMethodInfo,
  ReflectionServiceInfo,
} from '@/types';
import { GrpcCodeDialog } from './GrpcCodeDialog';
import { GrpcDeadlineField } from './GrpcDeadlineField';
import { GrpcInvocationBar } from './GrpcInvocationBar';
import { GrpcMessageEditor } from './GrpcMessageEditor';
import { GrpcMethodContext } from './GrpcMethodContext';
import { GrpcMethodSelector } from './GrpcMethodSelector';
import GrpcProtoUploader from './GrpcProtoUploader';
import { GrpcReflectionErrorBanner } from './GrpcReflectionErrorBanner';
import { GrpcSchemaDriftBanner } from './GrpcSchemaDriftBanner';
import { GrpcSettingsPanel } from './GrpcSettingsPanel';
import { GrpcStreamingMessages } from './GrpcStreamingControls';
import { GrpcStreamingPanel } from './GrpcStreamingPanel';
import { GrpcUnknownFieldsLint } from './GrpcUnknownFieldsLint';
import { GrpcUnsupportedAuthNotice } from './GrpcUnsupportedAuthNotice';
import { runBuilderStream } from './runBuilderStream';

type GrpcSubTab =
  | 'message'
  | 'metadata'
  | 'auth'
  | 'settings'
  | 'scripts'
  | 'streaming'
  | 'web-stream';

function GrpcRequestBuilder() {
  const currentRequest = useActiveRequest('grpc');
  const activeTabId = useActiveTab()?.id;
  const updateRequest = useRequestStore((s) => s.updateRequest);
  const updateRequestForTab = useRequestStore((s) => s.updateRequestForTab);
  const setLoading = useRequestStore((s) => s.setLoading);
  const setCurrentResponseForTab = useRequestStore((s) => s.setCurrentResponseForTab);
  const setScriptResultForTab = useRequestStore((s) => s.setScriptResultForTab);
  const isLoading = useRequestStore((s) => s.isLoading);
  const addHistoryItem = useHistoryStore((s) => s.addHistoryItem);
  const { run: runViaRegistry, abort: abortRun } = useRequestRunner();
  const schemaDrift = useGrpcSchemaDrift();
  const [activeTab, setActiveTab] = useSubTabWithViolationJump<GrpcSubTab>('message', activeTabId);
  const [validation, setValidation] = useState<GrpcValidationState>(INITIAL_VALIDATION_STATE);
  const streamLog = useStreamMessageLog();
  const streamingMessages = streamLog.messages;
  const {
    activeRun: activeStreamRun,
    activeControl: streamControl,
    setFor: setStreamControlFor,
  } = useTabStreamControls(activeTabId);
  const [retryMaxAttempts, setRetryMaxAttempts] = useState(1);
  const [retryDelayMs, setRetryDelayMs] = useState(0);
  const [useCompression, setUseCompression] = useState(false);
  const [codeOpen, setCodeOpen] = useState(false);
  // Services from an uploaded .proto / descriptor set — the picker offers
  // them alongside (ahead of) reflection's, with request templates.
  const uploadedServices = useMemo(
    () => servicesFromUploadedSchema(currentRequest?.schema),
    [currentRequest?.schema]
  );

  // Stable URL reference for use in callbacks and effects — must compute before early return
  const grpcUrl = currentRequest?.url;

  // All hooks must be called before any early return — Rules of Hooks
  const validateUrl = useCallback((url: string) => {
    const result = validateGrpcUrl(url);
    setValidation((prev) => ({ ...prev, url: result }));
    return result.valid;
  }, []);

  const validateService = useCallback((service: string) => {
    const result = validateServiceField(service);
    setValidation((prev) => ({ ...prev, service: result }));
    return result.valid;
  }, []);

  const validateMethod = useCallback((method: string) => {
    const result = validateMethodField(method);
    setValidation((prev) => ({ ...prev, method: result }));
    return result.valid;
  }, []);

  const validateMessage = useCallback((message: string) => {
    const result = validateGrpcMessage(message);
    setValidation((prev) => ({ ...prev, message: result }));
    return result.valid;
  }, []);

  // Apply parent-side effects when the reflection hook surfaces a service
  // selection — push to the request store and re-run validators. Writes target
  // the tab this callback was created for, never whichever tab is active now.
  const handleReflectionServiceSelected = useCallback(
    (service: ReflectionServiceInfo) => {
      if (!activeTabId) return;
      updateRequestForTab(activeTabId, { service: service.fullName });
      validateService(service.fullName);
      // Snapshot the reflected descriptors (#871); a changed schema is held as drift (#937).
      schemaDrift.onServiceReflected(service);
    },
    [activeTabId, updateRequestForTab, validateService, schemaDrift.onServiceReflected]
  );

  // Apply parent-side effects when the reflection hook surfaces a method
  // selection — push name/methodType to the store, generate a request
  // template if the schema is known, and re-run validators. Template
  // generation lives here (not in the hook) because we own validateMessage
  // and the request store.
  const handleReflectionMethodSelected = useCallback(
    (method: ReflectionMethodInfo) => {
      // Snapshot the request *before* writing — the same-method check below
      // must see the previous selection, not the one written just after.
      if (!activeTabId) return;
      const prevRequest = useRequestStore
        .getState()
        .tabs.find((t) => t.id === activeTabId)?.request;
      const prevMethod = prevRequest?.type === 'grpc' ? prevRequest.method : undefined;
      const prevMessage = prevRequest?.type === 'grpc' ? prevRequest.message.trim() : '';
      updateRequestForTab(activeTabId, { method: method.name });
      validateMethod(method.name);
      let methodType: GrpcMethodType = 'unary';
      if (method.clientStreaming && method.serverStreaming) {
        methodType = 'bidirectional-streaming';
      } else if (method.serverStreaming) {
        methodType = 'server-streaming';
      } else if (method.clientStreaming) {
        methodType = 'client-streaming';
      }
      updateRequestForTab(activeTabId, { methodType });
      if (method.inputMessageSchema && method.inputMessageSchema.fields.length > 0) {
        // Auto-discovery re-selects the current method after every remount
        // (tab switches included). Only regenerate the template when the
        // method actually changed or the message is still empty/default —
        // otherwise we'd clobber a user-edited message.
        if (prevMethod === method.name && prevMessage && prevMessage !== '{}') {
          validateMessage(prevMessage);
        } else {
          const template = generateRequestTemplate(method.inputMessageSchema);
          updateRequestForTab(activeTabId, { message: template });
          validateMessage(template);
        }
      }
    },
    [activeTabId, updateRequestForTab, validateMethod, validateMessage]
  );

  const reflection = useGrpcReflection({
    url: grpcUrl,
    scopeKey: activeTabId,
    ...(currentRequest && { request: currentRequest }), // reflection sends its metadata/auth
    autoDiscover: !!currentRequest,
    onServiceSelected: handleReflectionServiceSelected,
    onMethodSelected: handleReflectionMethodSelected,
    // Let auto-discovery restore this selection instead of resetting to the
    // first service/method after a remount.
    ...(currentRequest?.service && { currentServiceName: currentRequest.service }),
    ...(currentRequest?.method && { currentMethodName: currentRequest.method }),
  });

  // Send generations. `sendRunRef` is the latest send from ANY tab: it owns the
  // builder-wide stream log. `tabRunRef` is the latest send per tab: a cancelled
  // stream settles after Cancel re-enables Send, so its late callbacks must not
  // clobber a newer send's response / loading in the same tab — while a send in
  // another tab must not silence them.
  const sendRunRef = useRef(0);
  const tabRunRef = useRef(new Map<string, number>());
  // Unary runs the user cancelled; the retry loop checks it between attempts.
  const cancelledRunsRef = useRef(new Set<number>());

  const activeMetadataCount = currentRequest?.metadata.filter((m) => m.enabled).length ?? 0;
  const hasScripts =
    !!currentRequest?.preRequestScript?.trim() || !!currentRequest?.testScript?.trim();

  const subTabs = useMemo(() => {
    const tabs: Array<{
      value: GrpcSubTab;
      label: string;
      count?: number;
      badge?: string;
    }> = [
      // Canonical order: payload · headers/metadata · auth · scripts · settings.
      { value: 'message', label: 'Message' },
      {
        value: 'metadata',
        label: 'Metadata',
        ...(activeMetadataCount > 0 ? { count: activeMetadataCount } : {}),
      },
      {
        value: 'auth',
        label: 'Auth',
        ...(currentRequest?.auth.type && currentRequest.auth.type !== 'none'
          ? { badge: currentRequest.auth.type }
          : {}),
      },
      { value: 'scripts', label: 'Scripts', ...(hasScripts ? { badge: 'on' } : {}) },
      { value: 'settings', label: 'Settings' },
    ];
    if (streamingMessages.length > 0 || streamLog.dropped > 0) {
      tabs.push({ value: 'streaming', label: 'Stream', count: streamingMessages.length });
    }
    if (currentRequest?.methodType && currentRequest.methodType !== 'unary') {
      tabs.push({ value: 'web-stream', label: 'Web stream' });
    }
    return tabs;
  }, [
    activeMetadataCount,
    currentRequest?.auth.type,
    currentRequest?.methodType,
    hasScripts,
    streamLog.dropped,
    streamingMessages.length,
  ]);

  const announcer = useOptionalAnnouncer();
  const unresolvedVariables = useUnresolvedVariables(
    currentRequest
      ? [
          currentRequest.url,
          currentRequest.message,
          ...currentRequest.metadata.filter((m) => m.enabled).flatMap((m) => [m.key, m.value]),
        ]
      : []
  );

  const sendShortcut = useSendShortcut();
  if (!currentRequest) {
    return null;
  }

  const grpcRequest: GrpcRequest = currentRequest;
  // 0 = no deadline (streaming opt-out); unary always gets one.
  const timeoutMs = grpcDeadlineMs(grpcRequest);
  const protoSnapshot = grpcRequest.schema?.kind === 'proto' ? grpcRequest.schema : null;
  const uploaded = uploadedDescriptors(grpcRequest.schema);
  // Web Stream panel schema derives from the request's own snapshot (per tab),
  // not from component state set by Send.
  const streamSchema = grpcRunOptionsFromRequest(grpcRequest);
  const reflectionResult = reflection.result;
  const reflectionServices: ReflectionServiceInfo[] = reflectionResult?.success
    ? reflectionResult.services
    : [];
  const picker = mergeMethodPicker({
    uploaded: uploadedServices,
    reflected: reflectionServices,
    reflectedService: reflection.selectedService,
    reflectedMethod: reflection.selectedMethod,
    service: grpcRequest.service,
    method: grpcRequest.method,
  });
  const handlePickService = (service: ReflectionServiceInfo) => {
    if (!picker.isUploaded(service.fullName)) {
      reflection.selectService(service);
      return;
    }
    handleServiceChange(service.fullName);
    const first = service.methods[0];
    if (first) handleReflectionMethodSelected(first);
  };
  const handlePickMethod = (method: ReflectionMethodInfo) => {
    if (picker.uploadedSelected) handleReflectionMethodSelected(method);
    else reflection.selectMethod(method);
  };
  // After an upload: pick its first method with a generated request template.
  const handleSchemaUploaded = (schema: GrpcSchemaSnapshot) => {
    schemaDrift.saveUpload(schema);
    const first = servicesFromUploadedSchema(schema)[0];
    if (!first || !activeTabId) return;
    updateRequestForTab(activeTabId, { service: first.fullName });
    validateService(first.fullName);
    const method = first.methods[0];
    if (method) handleReflectionMethodSelected(method);
  };

  const handleMethodTypeChange = (methodType: GrpcMethodType) => {
    updateRequest({ methodType });
    streamLog.reset();
  };

  const handleUrlChange = (url: string) => {
    updateRequest({ url });
    validateUrl(url);
  };

  const handleServiceChange = (service: string) => {
    updateRequest({ service });
    validateService(service);
  };

  const handleMethodChange = (method: string) => {
    updateRequest({ method });
    validateMethod(method);
  };

  const handleMessageChange = (message: string) => {
    updateRequest({ message });
    validateMessage(message);
  };

  const handleAuthChange = (auth: AuthConfigType) => {
    updateRequest({ auth });
  };

  const handleSendRequest = async () => {
    const originTabId = activeTabId;
    if (!originTabId) return;
    const urlValid = validateUrl(grpcRequest.url);
    const serviceValid = validateService(grpcRequest.service);
    const methodValid = validateMethod(grpcRequest.method);
    const messageValid = validateMessage(grpcRequest.message);

    if (!urlValid || !serviceValid || !methodValid || !messageValid) {
      toast.error('Validation failed', {
        description: 'Please fix the validation errors before sending the request',
      });
      return;
    }

    // Schema validation against reflection schema (if available)
    if (picker.selectedMethod?.inputMessageSchema && grpcRequest.message) {
      try {
        const parsed = JSON.parse(grpcRequest.message);
        const schemaValidation = validateRequestAgainstSchema(
          parsed,
          picker.selectedMethod.inputMessageSchema
        );
        if (!schemaValidation.valid) {
          toast.warning('Schema validation warnings', {
            description: schemaValidation.errors.slice(0, 3).join('; '),
          });
        }
      } catch {
        // JSON parse already handled above by validateMessage
      }
    }

    const runId = ++sendRunRef.current;
    tabRunRef.current.set(originTabId, runId);
    setLoading(true, originTabId);
    streamLog.reset();
    setScriptResultForTab(originTabId, null);
    const startTime = Date.now();

    try {
      let protoContent = '';
      let protoFileName: string;
      // Raw reflection descriptors (Electron only) — preferred over the
      // reconstructed `.proto` text, which is lossy (drops enums / well-known
      // types / maps / oneofs). The text is still generated for display + the
      // web Connect path; Electron loads the descriptor set instead.
      let descriptors: string[] | undefined;

      if (protoSnapshot) {
        protoContent = protoSnapshot.text;
        protoFileName = protoSnapshot.fileName;
      } else if (uploaded) {
        descriptors = uploaded.descriptors; // an upload beats reflection (#891)
        protoFileName = uploaded.fileName;
      } else if (reflection.result?.success && reflection.selectedService) {
        descriptors = reflection.selectedService.descriptors;
        protoContent = generateProtoFromReflection(grpcRequest.service, reflection.selectedService);
        protoFileName = 'generated.proto';
      } else if (canUseDescriptorSnapshot(grpcRequest)) {
        // Persisted reflection snapshot (reflection unreachable right now) —
        // the descriptors encode the call (Electron, gRPC-Web, Connect streams)
        // and gate unknown keys (web Connect unary); proto text is unused.
        descriptors = grpcRequest.schema.descriptors;
        protoContent = '';
        protoFileName = 'snapshot.proto';
      } else {
        toast.error('Proto file or reflection required', {
          description: 'Please upload a .proto file or use a server with gRPC reflection enabled.',
        });
        setLoading(false, originTabId);
        return;
      }

      // Every call type runs through the registry runner. The gRPC protocol
      // module handles transport selection (Electron vs proxy / Connect),
      // pre/test scripts, and history persistence — Electron requires proto
      // bytes via protocolOptions which the proxy ignores.
      const protocolOptions = {
        protoContent,
        protoFileName,
        ...(descriptors?.length ? { descriptors } : {}),
        timeoutMs,
        useCompression,
      };

      if (grpcRequest.methodType !== 'unary') {
        // Streams (#917): live messages + outbound controls via stream hooks;
        // the runner resolves after the stream ends with the aggregated
        // response. The web supports server streams only — client / bidi
        // fail with a desktop-only error from the streaming client.
        // The shared stream log shows the latest send from any tab; the tab's
        // own response / spinner follow the latest send from THAT tab.
        const current = () => sendRunRef.current === runId;
        const currentInTab = () => tabRunRef.current.get(originTabId) === runId;
        void runBuilderStream({
          request: grpcRequest,
          protocolOptions,
          run: runViaRegistry,
          retryMaxAttempts,
          retryDelayMs,
          onMessage: (text) => current() && streamLog.append(text),
          onReset: () => current() && streamLog.reset(),
          setStreamControl: (control) =>
            currentInTab() && setStreamControlFor(originTabId, runId, control),
        })
          .then((response) => currentInTab() && setCurrentResponseForTab(originTabId, response))
          .catch((err: unknown) => {
            const errorResponse = createErrorResponse(grpcRequest.id, err, startTime);
            addHistoryItem(grpcRequest, errorResponse);
            if (!currentInTab()) return;
            setCurrentResponseForTab(originTabId, errorResponse);
            toast.error('gRPC stream error', {
              description: err instanceof Error ? err.message : String(err),
            });
          })
          .finally(() => {
            setStreamControlFor(originTabId, runId, null);
            if (currentInTab()) setLoading(false, originTabId);
          });
        return;
      }

      const { response, scriptResult } = await runUnaryWithRetry({
        runOnce: () => runViaRegistry(grpcRequest, 'grpc', { protocolOptions }),
        maxAttempts: retryMaxAttempts,
        delayMs: retryDelayMs,
        isCancelled: () => cancelledRunsRef.current.has(runId),
        onRetry: (attempt) => toast.info(`Retrying... (attempt ${attempt}/${retryMaxAttempts})`),
      });
      const grpcResponse = response as GrpcResponse;

      setCurrentResponseForTab(originTabId, grpcResponse);

      mirrorGrpcCallToConsole(grpcRequest, grpcResponse, scriptResult);

      if (grpcResponse.grpcStatus === 0) {
        announcer?.announceSuccess(`gRPC call OK in ${grpcResponse.time} ms`);
        if (grpcResponse.messages) {
          streamLog.replace(grpcResponse.messages, grpcResponse.droppedMessages);
        }
      } else {
        announcer?.announceError(
          `gRPC call failed: ${grpcResponse.grpcStatus} ${grpcResponse.grpcStatusText || 'Unknown error'}`
        );
        toast.error(`gRPC Error: ${grpcResponse.grpcStatus}`, {
          description: grpcResponse.grpcStatusText || 'Unknown error',
        });
      }
    } catch (error: unknown) {
      // Always clear loading on error — stream never started if we're in catch
      setLoading(false, originTabId);
      setStreamControlFor(originTabId, runId, null);
      if (isAbortError(error)) {
        // A cancel is not a failure: no error response or history entry (like the runner).
        markCancelledSend(originTabId, Date.now() - startTime);
        toast.info('Request cancelled', { duration: 2000 });
        return;
      }
      console.error('gRPC request error:', error);
      const errorResponse = createErrorResponse(grpcRequest.id, error, startTime);
      setCurrentResponseForTab(originTabId, errorResponse);
      addHistoryItem(grpcRequest, errorResponse);
      announcer?.announceError(
        `gRPC call failed: ${error instanceof Error ? error.message : 'request failed'}`
      );

      if (error instanceof GrpcClientError) {
        toast.error(`gRPC Error: ${error.statusCode}`, { description: error.message });
      } else {
        const errorMessage = error instanceof Error ? error.message : 'gRPC request failed';
        toast.error('Request failed', { description: errorMessage });
      }
    } finally {
      cancelledRunsRef.current.delete(runId);
      if (grpcRequest.methodType === 'unary') {
        setLoading(false, originTabId);
      }
    }
  };

  const isFormValid = () => {
    return (
      grpcRequest.url &&
      grpcRequest.service &&
      grpcRequest.method &&
      validation.url.valid &&
      validation.service.valid &&
      validation.method.valid &&
      validation.message.valid
    );
  };

  // Cancel acts on the ACTIVE tab's send only — never another tab's.
  const cancelInFlight = () => {
    if (!activeTabId) return;
    if (activeStreamRun) {
      activeStreamRun.control.cancelStream();
      setStreamControlFor(activeTabId, activeStreamRun.runId, null);
      setLoading(false, activeTabId);
    } else {
      const runId = tabRunRef.current.get(activeTabId);
      if (runId !== undefined) cancelledRunsRef.current.add(runId);
      abortRun(activeTabId);
    }
  };

  // Cmd/Ctrl+Enter invokes; pressed again while in flight it cancels (like HTTP).
  sendShortcut.current = isLoading
    ? cancelInFlight
    : isFormValid()
      ? () => void handleSendRequest()
      : null;

  return (
    <div className="flex-1 flex flex-col min-h-0 p-2.5 gap-2.5">
      {/* Target bar: full width above the request/response split (RequestWorkspace hosts it). */}
      <TargetBarPortal>
        <GrpcInvocationBar
          methodType={grpcRequest.methodType}
          url={grpcRequest.url}
          isLoading={isLoading}
          isFormValid={!!isFormValid()}
          streamControl={streamControl}
          urlError={validation.url.error}
          isUrlValid={validation.url.valid}
          onMethodTypeChange={handleMethodTypeChange}
          onUrlChange={handleUrlChange}
          onSend={handleSendRequest}
          onCancel={cancelInFlight}
          onCancelStream={cancelInFlight}
          onCode={() => setCodeOpen(true)}
          unresolvedVariables={unresolvedVariables}
        />
      </TargetBarPortal>

      {/* Request builder body — single column. The response panel is a
          resizable sibling supplied by the route (ResizableLayout), so this
          reads as request-left / response-right like HTTP / GraphQL. */}
      <div className="flex-1 flex flex-col gap-2.5 min-h-0 min-w-0">
        <GrpcMethodContext
          methodName={grpcRequest.method}
          methodType={grpcRequest.methodType}
          selectedMethod={picker.selectedMethod}
          showSchema={reflection.showSchema}
          onToggleSchema={() => reflection.setShowSchema(!reflection.showSchema)}
        />

        <Floater
          radius="panel"
          elevation="float"
          className="flex-1 flex flex-col min-h-0 overflow-hidden"
          style={{ background: 'var(--sp-surface)' }}
        >
          <SubTabBar<GrpcSubTab>
            tabs={subTabs}
            value={activeTab}
            onChange={setActiveTab}
            right={
              <GrpcDeadlineField
                key={activeTabId ?? 'no-active-tab'}
                request={grpcRequest}
                onChange={(timeout) => updateRequest({ timeout })}
              />
            }
          />

          {/* Inline service/method picker — kept available so users can edit
                service/method names directly. Reflection drives the dropdown,
                free-text takes over when reflection is unavailable. */}
          {/* flex-wrap: in a narrow request pane Discover / Upload drop to a second
              line instead of being clipped at the pane edge. */}
          <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-sp-line">
            <GrpcMethodSelector
              services={picker.services}
              selectedService={picker.selectedService}
              selectedMethod={picker.selectedMethod}
              serviceValue={grpcRequest.service}
              methodValue={grpcRequest.method}
              serviceValidation={validation.service}
              methodValidation={validation.method}
              onSelectService={handlePickService}
              onSelectMethod={handlePickMethod}
              onServiceTextChange={handleServiceChange}
              onMethodTextChange={handleMethodChange}
            />
            <Button
              variant="ghost"
              size="sm"
              onClick={() => reflection.discover(false)}
              disabled={reflection.loading || !grpcRequest.url}
              title="Discover services via gRPC reflection"
              className="h-8 shrink-0 text-sp-12"
            >
              {reflection.loading ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <Radio className="mr-1.5 h-3.5 w-3.5" />
              )}
              {reflection.loading ? 'Discovering…' : 'Discover'}
            </Button>
            <GrpcProtoUploader
              protoFileName={protoSnapshot?.fileName ?? uploaded?.fileName ?? null}
              onSchemaLoaded={handleSchemaUploaded}
              onServiceChange={handleServiceChange}
              onMethodChange={handleMethodChange}
              onMethodTypeChange={handleMethodTypeChange}
            />
          </div>

          {reflectionResult && !reflectionResult.success && (
            <GrpcReflectionErrorBanner error={reflectionResult.error} />
          )}

          <GrpcSchemaDriftBanner drift={schemaDrift} />

          <div className="text-sp-11 font-mono text-sp-muted px-3 py-1.5 border-b border-sp-line">
            {getMethodTypeDescription(grpcRequest.methodType)}
          </div>

          <SubTabPanel tabKey={activeTab} className="flex-1 min-h-0 overflow-auto">
            {activeTab === 'message' && (
              <div className="p-3">
                <GrpcUnknownFieldsLint onMessageChange={handleMessageChange} />
                <GrpcMessageEditor
                  value={grpcRequest.message}
                  onChange={handleMessageChange}
                  error={validation.message.error}
                  isValid={validation.message.valid}
                  {...(activeTabId ? { editorPath: `tab-${activeTabId}-grpc-message` } : {})}
                  {...(activeTabId ? { modelOwner: activeTabId } : {})}
                />
              </div>
            )}

            {activeTab === 'metadata' && (
              <div className="p-3 space-y-3">
                <p className="text-sp-11 text-sp-muted font-mono">
                  gRPC metadata (headers). Common: authorization, content-type, grpc-timeout
                </p>
                <KeyValueTable
                  items={grpcRequest.metadata}
                  onChange={(metadata) => updateRequest({ metadata })}
                  itemLabel="metadata"
                  addLabel="Add metadata"
                  resolvesVariables="request"
                />
                {grpcRequest.auth.type !== 'none' && (
                  <div className="p-3 rounded-sp-btn border border-sp-line bg-sp-surface-lo">
                    <div className="sp-label mb-1">Auth metadata (auto-injected)</div>
                    <pre className="text-sp-11 text-sp-muted whitespace-pre-wrap font-mono">
                      {describeGrpcAuthMetadata(grpcRequest.auth)}
                    </pre>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'auth' && (
              <AuthTab
                request={grpcRequest}
                onChange={handleAuthChange}
                // Only metadata-applicable types; an imported sign-at-wire type keeps
                // GrpcUnsupportedAuthNotice and a blocked send (#900).
                groups={HEADER_AUTH_GROUPS}
                ariaLabel="gRPC authentication type"
                notices={
                  <>
                    <p className="text-sp-11 text-sp-muted font-mono">
                      Authentication will be automatically converted to gRPC metadata.
                    </p>
                    <GrpcUnsupportedAuthNotice request={grpcRequest} />
                  </>
                }
              />
            )}

            {activeTab === 'settings' && (
              <div className="p-3">
                <GrpcSettingsPanel
                  retryMaxAttempts={retryMaxAttempts}
                  retryDelayMs={retryDelayMs}
                  useCompression={useCompression}
                  onRetryMaxAttemptsChange={setRetryMaxAttempts}
                  onRetryDelayMsChange={setRetryDelayMs}
                  onUseCompressionChange={setUseCompression}
                  wireProtocol={grpcRequest.wireProtocol}
                  onWireProtocolChange={(wireProtocol) => updateRequest({ wireProtocol })}
                />
              </div>
            )}

            {activeTab === 'scripts' && (
              <ScriptsEditor
                preRequestScript={grpcRequest.preRequestScript || ''}
                testScript={grpcRequest.testScript || ''}
                onPreRequestScriptChange={(script) => updateRequest({ preRequestScript: script })}
                onTestScriptChange={(script) => updateRequest({ testScript: script })}
              />
            )}

            {activeTab === 'streaming' &&
              (streamingMessages.length > 0 || streamLog.dropped > 0) && (
                <div className="p-3">
                  <GrpcStreamingMessages
                    messages={streamingMessages}
                    dropped={streamLog.dropped}
                    positions={streamLog.positions}
                    exportName={`${grpcRequest.service}-${grpcRequest.method}-stream`}
                    exportMeta={{
                      protocol: 'grpc',
                      method: `${grpcRequest.service}/${grpcRequest.method}`,
                    }}
                    onClear={streamLog.reset}
                  />
                </div>
              )}

            {activeTab === 'web-stream' && grpcRequest.methodType !== 'unary' && (
              <GrpcStreamingPanel
                request={grpcRequest}
                {...(streamSchema.protoContent ? { protoContent: streamSchema.protoContent } : {})}
                {...(streamSchema.protoFileName
                  ? { protoFileName: streamSchema.protoFileName }
                  : {})}
                descriptors={
                  streamSchema.descriptors ??
                  uploaded?.descriptors ??
                  reflection.selectedService?.descriptors
                }
              />
            )}
          </SubTabPanel>
        </Floater>
      </div>
      <GrpcCodeDialog open={codeOpen} onOpenChange={setCodeOpen} request={grpcRequest} />
    </div>
  );
}

export default withErrorBoundary(GrpcRequestBuilder);
