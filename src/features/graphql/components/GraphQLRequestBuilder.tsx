'use client';

import { hasResponseVariables } from '@shared/scripts/response-variable-rows';
import { CheckCircle } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { v4 as uuidv4 } from 'uuid';
import { useConfirmDialog } from '@/components/shared/ConfirmDialog';
import { withErrorBoundary } from '@/components/shared/ErrorBoundary';
import { KeyValueTable } from '@/components/shared/KeyValueTable';
import { TargetBarPortal } from '@/components/shared/TargetBarSlot';
import { useUnresolvedVariables } from '@/components/shared/UnresolvedVariablesChip';
import { Floater, type SubTab, SubTabBar, SubTabPanel } from '@/components/ui/spatial';
import { AuthTab } from '@/features/auth/components/AuthTab';
import {
  mirrorGraphQLCallToConsole,
  mirrorSubscriptionMessage,
} from '@/features/graphql/lib/graphqlConsoleMirror';
import {
  GRAPHQL_SENT_BODY_OPTION,
  parseGraphQLErrors,
  parseGraphQLErrorsFromBody,
  sentQueryFromBody,
  summarizeGraphQLErrors,
} from '@/features/graphql/lib/graphqlErrors';
import {
  buildGraphQLWireRequest,
  graphqlMethodOf,
  hasIncrementalDirective,
} from '@/features/graphql/lib/graphqlHttp';
import { createIncrementalSend } from '@/features/graphql/lib/incrementalSend';
import { insertFieldIntoSelection } from '@/features/graphql/lib/insertField';
import {
  applyOperationSelection,
  applyQueryEdit,
  type GraphQLOperationInfo,
  isSameOperation,
  type OperationAnchor,
  operationForRun,
  resolveGraphQLOperationState,
  runButtonLabel,
} from '@/features/graphql/lib/operationSelection';
import { buildGraphQLRequestBody } from '@/features/graphql/lib/queryParser';
import { describeSchemaProvenance } from '@/features/graphql/lib/schemaImport';
import { prepareSubscriptionHandshake } from '@/features/graphql/lib/subscriptionAuth';
import { GraphQLSubscriptionClient } from '@/features/graphql/lib/subscriptionClient';
import {
  appendSubscriptionLog,
  emptySubscriptionLog,
  type SubscriptionLogState,
} from '@/features/graphql/lib/subscriptionLog';
import { describeSubscriptionError } from '@/features/graphql/lib/subscriptionSocket';
import { useEffectiveGraphQLSchema } from '@/features/graphql/lib/useEffectiveGraphQLSchema';
import {
  type ParsedVariablesText,
  parseVariablesText,
  readVariablesText,
  restoreBareVariables,
} from '@/features/graphql/lib/variablesText';
import {
  useGraphQLErrorStore,
  useOnGraphQLErrorFocus,
} from '@/features/graphql/store/useGraphQLErrorStore';
import { failureTitle } from '@/features/http/lib/classifyRequestError';
import type { RequestEvidence } from '@/features/http/lib/requestEvidence';
import { scriptOutcomeOf } from '@/features/http/lib/requestScriptPhases';
import { unsentHeaderReason } from '@/features/http/lib/unsentHeaders';
import { buildDisplayUrl } from '@/features/http/lib/urlQuery';
import type { ProtocolScriptResult } from '@/features/registry/types';
import { useRequestRunner } from '@/features/registry/useRequestRunner';
import { useCleartextCredentialsGuard } from '@/hooks/useCleartextCredentialsGuard';
import { useSendShortcut } from '@/hooks/useSendShortcut';
import { expiringLogin } from '@/lib/shared/connectLogin';
import { lazyComponent } from '@/lib/shared/lazyComponent';
import { isElectron } from '@/lib/shared/platform';
import { useActiveRequest, useActiveTab } from '@/store/selectors';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { schemaCacheKey, useGraphQLSchemaStore } from '@/store/useGraphQLSchemaStore';
import { useRequestStore } from '@/store/useRequestStore';
import { useUiStore } from '@/store/useUiStore';
import type {
  Response as ApiResponse,
  AuthConfig as AuthConfigType,
  GraphQLImportedSchema,
  HttpRequest,
} from '@/types';
import {
  downloadSchemaSDL,
  prettifyQuery,
  resolveSubscriptionPayload,
} from '../lib/builderActions';
import { GraphQLCodeDialog } from './GraphQLCodeDialog';
import { GraphQLMethodToggle } from './GraphQLMethodToggle';
import { GraphQLQueryToolbar } from './GraphQLQueryToolbar';
import { GraphQLSchemaHint } from './GraphQLSchemaHint';
import { GraphQLScriptsTab } from './GraphQLScriptsTab';
import { GraphQLSubscriptionErrors } from './GraphQLSubscriptionErrors';
import { GraphQLSubscriptionLog } from './GraphQLSubscriptionLog';
import { GraphQLTargetBar } from './GraphQLTargetBar';
import { GraphQLVariablesTab } from './GraphQLVariablesTab';
import { LoadSchemaDialog } from './LoadSchemaDialog';
import SchemaExplorer from './SchemaExplorer';
import { SubscriptionAuthNotice } from './SubscriptionAuthNotice';
import {
  SUBSCRIPTION_PROTOCOL_LABELS,
  SubscriptionProtocolSelect,
} from './SubscriptionProtocolSelect';

const REPLACE_IMPORTED_CONFIRM = {
  title: 'Replace imported schema?',
  description:
    'This request uses a schema you loaded by hand. Introspecting the endpoint will replace it with whatever the server returns (introspection may be disabled).',
  confirmText: 'Replace',
} as const;

const GraphQLBodyEditor = lazyComponent(() => import('./GraphQLBodyEditor'));

type TabValue = 'query' | 'variables' | 'headers' | 'auth' | 'scripts' | 'subscription';

const errorDetail = (err: unknown): string | undefined =>
  err instanceof Error ? err.message : typeof err === 'string' ? err : undefined;

function GraphQLRequestBuilder() {
  // GraphQL is HTTP under the hood — narrow the active tab to an HttpRequest.
  const currentRequest = useActiveRequest('http');
  const activeTabId = useActiveTab()?.id;
  const updateRequest = useRequestStore((s) => s.updateRequest);
  const setLoading = useRequestStore((s) => s.setLoading);
  const setCurrentResponseForTab = useRequestStore((s) => s.setCurrentResponseForTab);
  const setScriptResultForTab = useRequestStore((s) => s.setScriptResultForTab);
  const isLoading = useRequestStore((s) => s.isLoading);
  const url = currentRequest?.url ?? '';
  const fetchSchema = useGraphQLSchemaStore((s) => s.fetchSchema);
  const importedSchema = currentRequest?.graphqlSchema;
  const { result: schemaResult, executable: executableSchema } = useEffectiveGraphQLSchema(
    url,
    importedSchema
  );
  const cacheKey = useEnvironmentStore(() => (url ? schemaCacheKey(url) : ''));
  const schemaLoading = useGraphQLSchemaStore((s) =>
    cacheKey ? (s.loading[cacheKey] ?? false) : false
  );
  const { run: runViaRegistry, abort: abortRun } = useRequestRunner();
  const [selectedTab, setActiveTab] = useState<TabValue>('query');
  // Schema explorer is hidden by default so the query editor gets the full
  // builder width (side-by-side leaves the pane narrow); the URL-bar toggle
  // reveals it on demand, matching the gRPC/MCP catalog pattern.
  const [showSchema, setShowSchema] = useState(false);
  // Variables live on the active request (never in component state): the
  // builder is shared by every GraphQL tab, so local state would leak across them.
  const graphqlVariables = currentRequest?.body.graphqlVariables ?? '{}';
  const [subscriptionLog, setSubscriptionLog] =
    useState<SubscriptionLogState>(emptySubscriptionLog);
  const [isSubscribed, setIsSubscribed] = useState(false);
  const subscriptionClientRef = useRef<GraphQLSubscriptionClient | null>(null);
  const operationAnchorRef = useRef<OperationAnchor | null>(null);
  const recordCancelRef = useRef<(() => void) | null>(null);
  const endSubscription = () => {
    if (subscriptionClientRef.current) recordCancelRef.current?.();
    subscriptionClientRef.current?.disconnect();
    subscriptionClientRef.current = null;
    setIsSubscribed(false);
  };
  // It belongs to the tab that opened it: end it (and drop its log) on tab switch and unmount.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run (tear down) on every tab switch.
  useLayoutEffect(
    () => () => {
      endSubscription();
      setSubscriptionLog(emptySubscriptionLog);
    },
    [activeTabId]
  );
  const [loadSchemaOpen, setLoadSchemaOpen] = useState(false);
  const { confirm: confirmReplaceImported, DialogComponent: ReplaceImportedDialog } =
    useConfirmDialog(REPLACE_IMPORTED_CONFIRM);
  const cleartextGuard = useCleartextCredentialsGuard();
  const [codeOpen, setCodeOpen] = useState(false);

  const unresolvedVariables = useUnresolvedVariables(
    currentRequest
      ? [
          currentRequest.url,
          currentRequest.body.raw,
          graphqlVariables,
          ...currentRequest.headers.filter((h) => h.enabled).flatMap((h) => [h.key, h.value]),
        ]
      : []
  );

  const sendShortcut = useSendShortcut();
  // An errors panel asked to reveal a query location — show the editor.
  useOnGraphQLErrorFocus(activeTabId, () => setActiveTab('query'));
  if (!currentRequest) {
    return null;
  }

  const httpRequest: HttpRequest = currentRequest;
  const query = httpRequest.body.raw || '';
  // Operation + transport come from the AST of the selected operation (#903).
  const operationState = resolveGraphQLOperationState(query, httpRequest.body.graphqlOperationName);
  const { operationType, isSubscription } = operationState;
  // The Messages tab only exists for subscriptions; fall back to the editor if
  // the selected operation stops being one while it is active.
  const activeTab: TabValue =
    selectedTab === 'subscription' && !isSubscription ? 'query' : selectedTab;

  const activeHeaderCount = httpRequest.headers.filter((h) => h.enabled && h.key).length;
  const detectedVarCount = Object.keys(readVariablesText(graphqlVariables) ?? {}).length;
  const queryBytes = new Blob([query]).size;

  const handleSubscribe = async (
    operationName = operationState.operationName,
    variablesText = graphqlVariables
  ) => {
    // Effective auth: see lib/subscriptionAuth.ts (#878, #882).
    let handshake: ReturnType<typeof prepareSubscriptionHandshake>;
    const refreshLogin = expiringLogin({ requestId: httpRequest.id, auth: httpRequest.auth });
    if (refreshLogin) {
      const openClient = subscriptionClientRef.current;
      const refused = await refreshLogin();
      if (subscriptionClientRef.current !== openClient) return;
      if (refused) {
        toast.error(refused.error);
        return;
      }
    }
    try {
      handshake = prepareSubscriptionHandshake(httpRequest);
    } catch (err) {
      // e.g. a Postman auth-guard refusal (#1232): show why, connect nothing.
      toast.error(err instanceof Error ? err.message : 'Subscription failed');
      return;
    }
    const resolvedUrl = handshake.url;
    if (!resolvedUrl) {
      toast.error('URL required');
      return;
    }

    // {{vars}} in the query and variables resolve like the HTTP path does
    // (variables JSON-safely, so a quote in a value can't break the document).
    let resolved: ReturnType<typeof resolveSubscriptionPayload>;
    try {
      resolved = resolveSubscriptionPayload(query, variablesText);
    } catch (err) {
      toast.error('Invalid JSON in variables', { description: errorDetail(err) });
      return;
    }
    const { query: resolvedQuery, variables } = resolved;

    // ws:// / http:// sends auth in cleartext (#898): confirm first. Bail if
    // declined, or if another subscribe started while the dialog was open.
    const creds = { headers: handshake.headers, force: handshake.credentialed };
    if (cleartextGuard.needsConfirm(resolvedUrl, creds)) {
      if (!(await cleartextGuard.confirm()) || subscriptionClientRef.current) return;
    }

    setSubscriptionLog(emptySubscriptionLog);
    setIsSubscribed(true);
    const originTabId = activeTabId;
    if (originTabId) useGraphQLErrorStore.getState().clear(originTabId);

    for (const message of handshake.unapplied) toast.warning(message);
    const { headers } = handshake;
    const client = new GraphQLSubscriptionClient(resolvedUrl, headers, {
      connectionParams: handshake.connectionParams,
      ...(handshake.mainSide ? { mainSide: handshake.mainSide } : {}),
      stripOnOriginChange: handshake.stripOnOriginChange,
    });
    subscriptionClientRef.current = client;
    const consoleId = `graphql-${uuidv4().slice(0, 8)}`;
    const recordMessage = (msg: Parameters<typeof mirrorSubscriptionMessage>[3]) =>
      mirrorSubscriptionMessage(consoleId, operationName, httpRequest.url, msg);
    recordCancelRef.current = () => recordMessage({ type: 'cancelled', timestamp: Date.now() });

    client.connect({
      url: resolvedUrl,
      query: resolvedQuery,
      operationName,
      variables,
      headers,
      protocol: httpRequest.graphqlSubscriptionProtocol ?? 'auto',
      // A torn-down client (operation switch) can still deliver late
      // messages; only the current client may touch state.
      onMessage: (msg) => {
        if (subscriptionClientRef.current !== client) return;
        setSubscriptionLog((prev) => appendSubscriptionLog(prev, msg));
        recordMessage(msg);
        const nextErrors = msg.type === 'data' ? parseGraphQLErrors(msg.payload) : [];
        if (originTabId && nextErrors.length > 0) {
          useGraphQLErrorStore.getState().publish(originTabId, query, nextErrors);
        }
        if (msg.type === 'complete') {
          setIsSubscribed(false);
          subscriptionClientRef.current = null;
        }
      },
      onError: (err) => {
        if (subscriptionClientRef.current !== client) return;
        setIsSubscribed(false);
        subscriptionClientRef.current = null;
        toast.error('Subscription error', {
          description: describeSubscriptionError(err, 'See the Messages tab for details.'),
        });
      },
    });

    setActiveTab('subscription');
  };

  const handleUnsubscribe = () => {
    endSubscription();
    toast.info('Subscription cancelled');
  };

  const handleSendRequest = async (
    operationName = operationState.operationName,
    variablesText = graphqlVariables
  ) => {
    const originTabId = activeTabId;
    if (!originTabId) return;
    if (!httpRequest.url) {
      toast.error('URL required');
      return;
    }

    let parsedVariables: ParsedVariablesText;
    try {
      parsedVariables = parseVariablesText(variablesText);
    } catch (err) {
      toast.error('Invalid JSON in variables', { description: errorDetail(err) });
      return;
    }

    const envelope = buildGraphQLRequestBody(query, parsedVariables.variables, operationName);
    const wire = buildGraphQLWireRequest(httpRequest, envelope);
    if (!wire.ok) {
      toast.error('Cannot send with GET', { description: wire.error });
      return;
    }
    const { restore } = parsedVariables;
    const wireRequest = restoreBareVariables(wire.request, restore);
    let sent: RequestEvidence | undefined;
    const recordCall = (response: ApiResponse, scripts?: ProtocolScriptResult) =>
      mirrorGraphQLCallToConsole({
        request: wireRequest,
        typedUrl: buildDisplayUrl(httpRequest.url, httpRequest.params),
        body: restore(JSON.stringify(envelope)),
        query,
        variables: restore(JSON.stringify(parsedVariables.variables)),
        operationName,
        response,
        sent,
        scripts,
      });

    setLoading(true, originTabId);
    setScriptResultForTab(originTabId, null);
    const startedAt = Date.now();
    // The in-flight bar cancels THIS tab's run — one builder serves every
    // GraphQL tab, so another tab's send must stay untouched.
    useUiStore
      .getState()
      .setInFlight({ tabId: originTabId, startedAt, cancel: () => abortRun(originTabId) });

    // @defer / @stream: render each merged part as it arrives (#885).
    const incremental = createIncrementalSend({
      enabled: hasIncrementalDirective(query, operationName),
      requestId: httpRequest.id,
      startedAt,
      setResponse: (r) => setCurrentResponseForTab(originTabId, r),
      publishErrors: (errors) =>
        useGraphQLErrorStore.getState().publish(originTabId, query, errors),
    });
    const { stream } = incremental;
    try {
      let sentBody: string | undefined;
      const { response, scriptResult: runScripts } = await runViaRegistry(wireRequest, 'graphql', {
        protocolOptions: {
          [GRAPHQL_SENT_BODY_OPTION]: (body: string, evidence?: RequestEvidence) => {
            sentBody = body;
            sent = evidence;
          },
        },
        ...(stream ? { stream } : {}),
      });
      setCurrentResponseForTab(originTabId, response);

      recordCall(response, runScripts);

      // Locations index into the sent `query` → editor markers; the response
      // panel's Errors tab lists every entry with click-through.
      const graphqlErrors = parseGraphQLErrorsFromBody(response.body);
      useGraphQLErrorStore
        .getState()
        .publish(originTabId, query, graphqlErrors, sentQueryFromBody(sentBody));
      if (response.status === 0) {
        // The response panel explains it, unless another tab is open.
        if (useRequestStore.getState().activeTabId !== originTabId) {
          toast.error(`Request failed: ${failureTitle(response.body, isElectron())}`);
        }
      } else if (response.status < 200 || response.status >= 300) {
        toast.error(`Request failed: ${response.status}`, {
          description: response.statusText,
        });
      } else if (graphqlErrors.length > 0) {
        toast.error(summarizeGraphQLErrors(graphqlErrors.length), {
          description: 'See the Errors tab in the response panel.',
        });
      }
    } catch (error) {
      const aborted = error instanceof Error && error.name === 'AbortError';
      incremental.stop(aborted);
      if (aborted) {
        toast.info('Request cancelled', { duration: 2000 });
      } else {
        const errorMessage = error instanceof Error ? error.message : 'Request failed';
        // Replace the previous response so it is not mistaken for this send's
        // (the runner already surfaced any pre-request script output).
        const errorResponse: ApiResponse = {
          id: uuidv4(),
          requestId: httpRequest.id,
          status: 0,
          statusText: 'Error',
          headers: {},
          body: errorMessage,
          size: new Blob([errorMessage]).size,
          time: Date.now() - startedAt,
          timestamp: Date.now(),
        };
        setCurrentResponseForTab(originTabId, errorResponse);
        recordCall(errorResponse, scriptOutcomeOf(error)?.scriptResult);
        toast.error('Request failed', { description: errorMessage });
      }
    } finally {
      setLoading(false, originTabId);
      useUiStore.getState().clearInFlight(originTabId);
    }
  };

  const handleAuthChange = (auth: AuthConfigType) => {
    updateRequest({ auth });
  };

  const handlePrettify = () => {
    const formatted = prettifyQuery(query);
    if (formatted !== null) updateRequest({ body: { ...httpRequest.body, raw: formatted } });
  };

  // Persist the picked operation and scope the variables to it; a live
  // subscription for another operation is torn down first.
  const selectOperation = (operation: GraphQLOperationInfo): string => {
    if (isSameOperation(operation, operationState.selected)) return graphqlVariables;
    if (subscriptionClientRef.current) handleUnsubscribe();
    const next = applyOperationSelection(httpRequest.body, operation, graphqlVariables);
    updateRequest({ body: next.body });
    return next.variables;
  };

  // Cmd/Ctrl+Enter in the query editor: run the operation under the cursor.
  const handleRunAtCursor = (offset: number) => {
    const operation = operationForRun(operationState, offset);
    if (!operation || !httpRequest.url) return;
    const variablesText = selectOperation(operation);
    if (operation.type === 'subscription') {
      if (!subscriptionClientRef.current) void handleSubscribe(operation.name, variablesText);
    } else if (!isLoading) {
      void handleSendRequest(operation.name, variablesText);
    }
  };

  const handleQueryChange = (raw: string) => {
    const last = operationAnchorRef.current;
    const anchor = last && last.tabId === activeTabId ? last : { tabId: activeTabId, index: 0 };
    const edit = applyQueryEdit(httpRequest.body, raw, anchor);
    operationAnchorRef.current = edit.anchor;
    updateRequest({ body: edit.body });
  };

  const handleVariablesChange = (value: string) => {
    updateRequest({ body: { ...httpRequest.body, graphqlVariables: value } });
  };

  const handleDownloadSDL = () => downloadSchemaSDL(executableSchema);

  const handleFieldSelect = (field: string) => {
    const next = insertFieldIntoSelection(query, field);
    if (next === null) {
      toast.info('Cannot add field', {
        description: 'Add a selection set ({ … }) to the query first.',
      });
      return;
    }
    updateRequest({ body: { ...httpRequest.body, raw: next } });
    setActiveTab('query');
  };

  const handleSchemaLoaded = (schema: GraphQLImportedSchema, typeCount: number) => {
    if (!updateRequest({ graphqlSchema: schema })) return;
    setLoadSchemaOpen(false);
    setShowSchema(true);
    toast.success('Schema loaded', {
      description: `${typeCount} type${typeCount === 1 ? '' : 's'}${schema.fileName ? ` from ${schema.fileName}` : ''}`,
    });
  };

  const handleClearImportedSchema = () => {
    updateRequest({ graphqlSchema: undefined });
  };

  const handleRefreshSchema = async () => {
    if (!url) {
      toast.error('Set a URL first');
      return;
    }
    // Introspection runs through the same executor as Send, seeded with this
    // tab's auth, headers and settings (see introspectSchema).
    // An explicit Refresh always re-introspects — the cache TTL is for
    // passive reads, not for the user asking again.
    if (!importedSchema) {
      const result = await fetchSchema(url, {
        request: httpRequest,
        force: true,
        ...(activeTabId ? { tabId: activeTabId } : {}),
      });
      if (!result.success) {
        toast.error('Introspection failed', { description: result.error ?? 'Unknown error' });
      }
      return;
    }
    // An imported schema exists because introspection may be unavailable —
    // never discard it without the user's say-so, and only once introspection
    // has actually produced a replacement.
    if (!(await confirmReplaceImported())) return;
    const originTabId = activeTabId;
    // Pinned to the tab that asked: another tab may be active once the dialog closes.
    const result = await fetchSchema(url, {
      request: httpRequest,
      force: true,
      ...(originTabId ? { tabId: originTabId } : {}),
    });
    if (result?.success) {
      if (originTabId) {
        useRequestStore.getState().updateRequestForTab(originTabId, { graphqlSchema: undefined });
      }
      return;
    }
    toast.error('Introspection failed — kept the imported schema', {
      description: result?.error ?? 'Unknown error',
    });
  };

  const tabs: SubTab<TabValue>[] = [
    { value: 'query', label: 'Query', ...(operationType ? { badge: operationType } : {}) },
    {
      value: 'variables',
      label: 'Variables',
      ...(detectedVarCount > 0 ? { count: detectedVarCount } : {}),
    },
    {
      value: 'headers',
      label: 'Headers',
      ...(activeHeaderCount > 0 ? { count: activeHeaderCount } : {}),
    },
    { value: 'auth', label: 'Auth' },
    { value: 'scripts', label: 'Scripts' },
    ...(isSubscription
      ? ([
          {
            value: 'subscription',
            label: 'Messages',
            count: subscriptionLog.dataCount,
          },
        ] as SubTab<TabValue>[])
      : []),
  ];

  sendShortcut.current = !httpRequest.url
    ? null
    : isSubscription
      ? isSubscribed
        ? null
        : () => void handleSubscribe()
      : isLoading
        ? () => abortRun(activeTabId) // Cmd/Ctrl+Enter again cancels, like the HTTP builder.
        : () => void handleSendRequest();

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      {/* Target bar: full width above the request/response split (RequestWorkspace hosts it). */}
      <TargetBarPortal>
        <GraphQLTargetBar
          url={httpRequest.url}
          onUrlChange={(url) => updateRequest({ url })}
          methodToggle={
            <GraphQLMethodToggle
              method={graphqlMethodOf(httpRequest)}
              isSubscription={isSubscription}
              query={query}
              operationName={operationState.operationName}
              onChange={(method) => updateRequest({ method })}
            />
          }
          unresolvedVariables={unresolvedVariables}
          showSchema={showSchema}
          onToggleSchema={() => setShowSchema((s) => !s)}
          onCode={() => setCodeOpen(true)}
          runLabel={runButtonLabel(operationType)}
          operationType={operationType}
          actionTitle={
            isSubscription
              ? `Subscribe via ${SUBSCRIPTION_PROTOCOL_LABELS[httpRequest.graphqlSubscriptionProtocol ?? 'auto']}`
              : `HTTP ${graphqlMethodOf(httpRequest)}`
          }
          isSubscription={isSubscription}
          isSubscribed={isSubscribed}
          isLoading={isLoading}
          onSend={() => void handleSendRequest()}
          onCancel={() => abortRun(activeTabId)}
          onSubscribe={() => void handleSubscribe()}
          onUnsubscribe={handleUnsubscribe}
        />
      </TargetBarPortal>

      {/* Body: schema (toggleable) + editor */}
      <div className="flex-1 flex max-sm:flex-col gap-pane p-pane min-h-0 overflow-hidden max-sm:overflow-y-auto">
        {showSchema && (
          <SchemaExplorer
            schema={schemaResult?.schema ?? null}
            onFieldSelect={handleFieldSelect}
            onRefresh={() => void handleRefreshSchema()}
            onImport={() => setLoadSchemaOpen(true)}
            onClearImported={handleClearImportedSchema}
            loading={schemaLoading}
            loaded={Boolean(schemaResult?.success)}
            error={schemaResult && !schemaResult.success ? schemaResult.error : undefined}
            importedFrom={importedSchema ? describeSchemaProvenance(importedSchema) : undefined}
          />
        )}

        {/* Editor pane */}
        <Floater
          radius="panel"
          elevation="float"
          className="@container flex-1 flex flex-col min-w-0 min-h-0 max-sm:min-h-100 overflow-hidden"
        >
          <SubTabBar<TabValue>
            tabs={tabs}
            value={activeTab}
            onChange={setActiveTab}
            right={
              activeTab === 'query' ? (
                <GraphQLQueryToolbar
                  queryBytes={queryBytes}
                  canPrettify={Boolean(query.trim())}
                  canDownloadSDL={Boolean(executableSchema)}
                  onPrettify={handlePrettify}
                  onLoadSchema={() => setLoadSchemaOpen(true)}
                  onDownloadSDL={handleDownloadSDL}
                />
              ) : activeTab === 'auth' && httpRequest.auth.type !== 'none' ? (
                <CheckCircle className="h-3 w-3 text-success" aria-hidden="true" />
              ) : activeTab === 'scripts' &&
                (httpRequest.preRequestScript?.trim() ||
                  httpRequest.testScript?.trim() ||
                  hasResponseVariables(httpRequest)) ? (
                <CheckCircle className="h-3 w-3 text-success" aria-hidden="true" />
              ) : null
            }
          />

          {/* Tab content */}
          <SubTabPanel tabKey={activeTab} className="flex flex-1 min-h-0 flex-col overflow-hidden">
            {activeTab === 'query' && !executableSchema && !schemaLoading && (
              <GraphQLSchemaHint
                failed={Boolean(schemaResult && !schemaResult.success)}
                canIntrospect={Boolean(httpRequest.url)}
                onShowDetails={() => setShowSchema(true)}
                onIntrospect={() => void handleRefreshSchema()}
                onLoadFile={() => setLoadSchemaOpen(true)}
              />
            )}
            {activeTab === 'query' && (
              <GraphQLBodyEditor
                query={query}
                variables={graphqlVariables}
                url={httpRequest.url}
                importedSchema={importedSchema}
                onQueryChange={handleQueryChange}
                onVariablesChange={handleVariablesChange}
                operationName={operationState.operationName}
                onSelectOperation={selectOperation}
                onRunAtCursor={handleRunAtCursor}
              />
            )}

            {activeTab === 'variables' && (
              <GraphQLVariablesTab
                tabId={activeTabId}
                value={graphqlVariables}
                onChange={handleVariablesChange}
              />
            )}

            {activeTab === 'headers' && (
              <div className="p-3 overflow-auto h-full">
                <p className="text-sp-12 text-sp-muted mb-3">
                  Content-Type: application/json (POST) and a GraphQL-over-HTTP Accept header are
                  set automatically unless you add your own. Auth header is injected from the Auth
                  tab.
                </p>
                <KeyValueTable
                  key={activeTabId}
                  items={httpRequest.headers}
                  onChange={(headers) => updateRequest({ headers })}
                  itemLabel="header"
                  addLabel="Add header"
                  resolvesVariables="connection"
                  httpHeaders
                  unsentReasonFor={unsentHeaderReason}
                />
              </div>
            )}

            {activeTab === 'auth' && (
              <AuthTab
                request={httpRequest}
                onChange={handleAuthChange}
                ariaLabel="GraphQL authentication type"
                notices={
                  isSubscription ? <SubscriptionAuthNotice request={httpRequest} /> : undefined
                }
              />
            )}

            {activeTab === 'scripts' && (
              <GraphQLScriptsTab request={httpRequest} onChange={updateRequest} />
            )}

            {activeTab === 'subscription' && isSubscription && (
              <div className="p-3 overflow-auto h-full">
                <div className="mb-3">
                  <SubscriptionProtocolSelect
                    value={httpRequest.graphqlSubscriptionProtocol}
                    onChange={(p) => updateRequest({ graphqlSubscriptionProtocol: p })}
                    disabled={isSubscribed}
                  />
                </div>
                <GraphQLSubscriptionErrors
                  messages={subscriptionLog.messages}
                  tabId={activeTabId}
                />
                <GraphQLSubscriptionLog
                  messages={subscriptionLog.messages}
                  dropped={subscriptionLog.dropped}
                  isSubscribed={isSubscribed}
                  exportName={`${operationState.operationName ?? 'graphql'}-subscription`}
                  exportMeta={{ protocol: 'graphql', url: httpRequest.url }}
                  onClear={() => setSubscriptionLog(emptySubscriptionLog)}
                />
              </div>
            )}
          </SubTabPanel>
        </Floater>
      </div>
      <LoadSchemaDialog
        open={loadSchemaOpen}
        onOpenChange={setLoadSchemaOpen}
        onLoad={handleSchemaLoaded}
      />
      <GraphQLCodeDialog
        open={codeOpen}
        onOpenChange={setCodeOpen}
        request={httpRequest}
        query={query}
        variables={graphqlVariables}
        operationType={operationType}
      />
      <ReplaceImportedDialog />
      <cleartextGuard.Dialog />
    </div>
  );
}

export default withErrorBoundary(GraphQLRequestBuilder);
