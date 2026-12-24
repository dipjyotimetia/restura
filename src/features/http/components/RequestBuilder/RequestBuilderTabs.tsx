'use client';

import { hasResponseVariables } from '@shared/scripts/response-variable-rows';
import { WandSparkles } from 'lucide-react';
import { useMemo } from 'react';
import { toast } from 'sonner';
import {
  HEADER_KEY_SUGGESTIONS,
  headerValueSuggestionsFor,
  ParamHeaderTable,
  toParamRow,
} from '@/components/shared/ParamHeaderTable';
import { Button } from '@/components/ui/button';
import { Segmented, type SubTab, SubTabBar, SubTabPanel } from '@/components/ui/spatial';
import { AuthTab } from '@/features/auth/components/AuthTab';
import { useInheritedAuth } from '@/features/auth/components/InheritedAuthHint';
import { CookiesButton } from '@/features/http/components/CookieManager/CookiesButton';
import RequestBodyEditor, { bodyEditorFills } from '@/features/http/components/RequestBodyEditor';
import {
  PathVariablesTable,
  usePathVariableRows,
} from '@/features/http/components/RequestBuilder/PathVariablesTable';
import RequestSettingsEditor from '@/features/http/components/RequestSettingsEditor';
import type { useHttpRequestPage } from '@/features/http/hooks/useHttpRequestPage';
import { bodySize } from '@/features/http/lib/bodySize';
import { formatJsonBody } from '@/features/http/lib/formatJsonBody';
import { unsentHeaderReason } from '@/features/http/lib/unsentHeaders';
import ScriptsEditor from '@/features/scripts/components/ScriptsEditor';
import { useVariableStatus } from '@/hooks/useVariableStatus';
import { cn } from '@/lib/shared/utils';
import { findVariableTokens, tokenDisplayStatus } from '@/lib/shared/variableTokens';
import type { AppSettings, AuthType, BodyType, HttpRequest } from '@/types';

type Handlers = ReturnType<typeof useHttpRequestPage>['handlers'];
type SubTabKey = 'params' | 'headers' | 'body' | 'auth' | 'scripts' | 'settings';

interface RequestBuilderTabsProps {
  request: HttpRequest;
  activeTab: SubTabKey;
  onTabChange: (tab: SubTabKey) => void;
  globalSettings: AppSettings;
  counts: { activeParams: number; activeHeaders: number };
  handlers: Handlers;
}

const AUTH_BADGE: Partial<Record<AuthType, string>> = {
  bearer: 'Bearer',
  basic: 'Basic',
  'api-key': 'API Key',
  oauth2: 'OAuth 2.0',
  oauth1: 'OAuth 1.0',
  'aws-signature': 'AWS',
  digest: 'Digest',
  ntlm: 'NTLM',
  wsse: 'WSSE',
};

// Short tab badge per configured body type — mirrors AUTH_BADGE so the Body
// tab signals "a body is set" without opening it. 'none' intentionally omitted.
const BODY_BADGE: Partial<Record<BodyType, string>> = {
  json: 'JSON',
  'form-data': 'Form',
  'x-www-form-urlencoded': 'Form',
  graphql: 'GQL',
  text: 'Raw',
  xml: 'XML',
  binary: 'Bin',
};

const BODY_OPTIONS: ReadonlyArray<{ value: BodyType; label: string }> = [
  { value: 'none', label: 'none' },
  { value: 'json', label: 'JSON' },
  { value: 'form-data', label: 'form-data' },
  { value: 'x-www-form-urlencoded', label: 'x-www-form-urlencoded' },
  { value: 'graphql', label: 'GraphQL' },
  { value: 'text', label: 'raw' },
  { value: 'xml', label: 'XML' },
  { value: 'binary', label: 'binary' },
];

const CONTENT_TYPE_FOR: Partial<Record<BodyType, string>> = {
  json: 'application/json',
  'form-data': 'multipart/form-data',
  'x-www-form-urlencoded': 'application/x-www-form-urlencoded',
  graphql: 'application/json',
  text: 'text/plain',
  xml: 'application/xml',
  binary: 'application/octet-stream',
};

function contentTypeFor(type: BodyType): string {
  return CONTENT_TYPE_FOR[type] ?? '—';
}

/** The value of the request's own enabled Content-Type header, if any (last wins). */
function userContentType(headers: HttpRequest['headers']): string | undefined {
  let value: string | undefined;
  for (const h of headers) {
    if (h.enabled && h.key.trim().toLowerCase() === 'content-type' && h.value.trim()) {
      value = h.value.trim();
    }
  }
  return value;
}

/** Short tab badge for which script phases are set ("Pre", "Test", "Pre+Test+Vars"). */
function scriptsBadge(request: HttpRequest): string | undefined {
  const pre = Boolean(request.preRequestScript?.trim());
  const test = Boolean(request.testScript?.trim());
  const parts = [
    ...(pre ? ['Pre'] : []),
    ...(test ? ['Test'] : []),
    ...(hasResponseVariables(request) ? ['Vars'] : []),
  ];
  return parts.length > 0 ? parts.join('+') : undefined;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

/**
 * Frame around the body editor: one well per view. The empty state sits on the
 * pane itself, and the GraphQL editor frames its own two wells.
 */
function bodyFrameClass(type: BodyType): string {
  if (type === 'none') return 'flex-1 flex flex-col items-center justify-center';
  if (type === 'graphql') return '-mx-3 -mt-2';
  return 'rounded-sp-card border border-sp-line bg-sp-code overflow-hidden';
}

export function RequestBuilderTabs({
  request,
  activeTab,
  onTabChange,
  globalSettings,
  counts,
  handlers,
}: RequestBuilderTabsProps) {
  const paramsCount = counts.activeParams;
  const headersCount = counts.activeHeaders;
  const getVarStatus = useVariableStatus();

  const inheritedAuth = useInheritedAuth(request);
  const scriptBadge = scriptsBadge(request);
  const hasSettingsOverride = request.settings !== undefined;
  const headerContentType = userContentType(request.headers);
  const tabs = useMemo(() => {
    // An inherited auth still goes out with the request, so badge it too.
    const authBadge =
      AUTH_BADGE[request.auth.type] ??
      (inheritedAuth
        ? `↑ ${AUTH_BADGE[inheritedAuth.auth.type] ?? inheritedAuth.auth.type}`
        : undefined);
    const bodyBadge = BODY_BADGE[request.body.type];
    const items: Array<SubTab<SubTabKey>> = [
      { value: 'params', label: 'Params' },
      { value: 'headers', label: 'Headers' },
      { value: 'body', label: 'Body' },
      { value: 'auth', label: 'Auth' },
      // Scripts / Settings otherwise give no hint that they change the send.
      {
        value: 'scripts',
        label: 'Scripts',
        ...(scriptBadge && { badge: scriptBadge, title: 'This request has scripts' }),
      },
      {
        value: 'settings',
        label: 'Settings',
        ...(hasSettingsOverride && {
          badge: 'Custom',
          title: 'This request overrides the global settings',
        }),
      },
    ];
    if (paramsCount > 0) items[0]!.count = paramsCount;
    if (headersCount > 0) items[1]!.count = headersCount;
    if (bodyBadge) items[2]!.badge = bodyBadge;
    if (authBadge) items[3]!.badge = authBadge;
    return items;
  }, [
    paramsCount,
    headersCount,
    request.auth.type,
    request.body.type,
    inheritedAuth,
    scriptBadge,
    hasSettingsOverride,
  ]);

  const bodyBytes = useMemo(() => bodySize(request.body), [request.body]);

  const variableList = useMemo(() => {
    const matches = new Set<string>();
    const collect = (s?: string) => {
      if (!s) return;
      for (const token of findVariableTokens(s)) {
        if (tokenDisplayStatus(token.name, getVarStatus) !== 'plain') matches.add(token.name);
      }
    };
    collect(request.url);
    collect(request.body.raw);
    request.params.forEach((p) => collect(p.value));
    request.pathVariables?.forEach((p) => collect(p.value));
    request.headers.forEach((h) => collect(h.value));
    return Array.from(matches);
  }, [
    request.url,
    request.body.raw,
    request.params,
    request.pathVariables,
    request.headers,
    getVarStatus,
  ]);

  const bodyFills = bodyEditorFills(request.body.type);
  const pathVariableRows = usePathVariableRows(request.url, request.pathVariables);

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <SubTabBar<SubTabKey>
        tabs={tabs}
        value={activeTab}
        onChange={onTabChange}
        right={<CookiesButton />}
      />

      <SubTabPanel tabKey={activeTab} className="flex-1 overflow-auto">
        {activeTab === 'params' && (
          <div className={cn('flex flex-col', pathVariableRows.length === 0 && 'h-full min-h-0')}>
            <ParamHeaderTable
              key={request.id}
              layout={pathVariableRows.length > 0 ? 'auto' : 'fill'}
              rows={request.params.map(toParamRow)}
              onRowChange={(row) =>
                handlers.updateParam(row.id, {
                  enabled: row.enabled,
                  key: row.key,
                  value: row.value,
                  ...(row.description !== undefined && { description: row.description }),
                })
              }
              onRowRemove={(id) => handlers.removeParam(id)}
              onAdd={(data) => handlers.addParam(data)}
              source={request.params}
              onReplaceAll={handlers.replaceParams}
              itemLabel="parameter"
              getStatus={getVarStatus}
            />
            <PathVariablesTable
              rows={pathVariableRows}
              onChange={handlers.replacePathVariables}
              getStatus={getVarStatus}
            />
          </div>
        )}

        {activeTab === 'headers' && (
          <ParamHeaderTable
            key={request.id}
            rows={request.headers.map(toParamRow)}
            onRowChange={(row) =>
              handlers.updateHeader(row.id, {
                enabled: row.enabled,
                key: row.key,
                value: row.value,
                ...(row.description !== undefined && { description: row.description }),
              })
            }
            onRowRemove={(id) => handlers.removeHeader(id)}
            onAdd={(data) => handlers.addHeader(data)}
            source={request.headers}
            onReplaceAll={handlers.replaceHeaders}
            itemLabel="header"
            keySuggestions={HEADER_KEY_SUGGESTIONS}
            valueSuggestionsFor={headerValueSuggestionsFor}
            unsentReasonFor={unsentHeaderReason}
            getStatus={getVarStatus}
          />
        )}

        {activeTab === 'body' && (
          <div
            className={cn(
              'p-3 flex flex-col gap-3',
              // Only the code editor fills the panel height; content-sized body
              // types keep auto height so the parent scroll container handles
              // overflow (e.g. many form-data rows) instead of clipping.
              (bodyFills || request.body.type === 'none') && 'h-full min-h-0'
            )}
          >
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <Segmented<BodyType>
                options={BODY_OPTIONS}
                value={request.body.type}
                onChange={handlers.changeBodyType}
                size="sm"
                ariaLabel="Body type"
                className="max-w-full overflow-x-auto no-scrollbar"
              />
              <div className="flex items-center gap-3">
                {request.body.type === 'json' && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 gap-1.5 text-sp-11"
                    disabled={!request.body.raw?.trim()}
                    onClick={() => {
                      const formatted = formatJsonBody(request.body.raw ?? '');
                      if (formatted === null) toast.error('The body isn’t valid JSON');
                      else handlers.changeBodyContent(formatted);
                    }}
                  >
                    <WandSparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    Beautify
                  </Button>
                )}
                {request.body.type !== 'none' && (
                  <div
                    data-testid="body-content-type"
                    className="flex flex-wrap items-center gap-x-1.5 text-sp-11 text-sp-muted font-mono"
                    {...(headerContentType && {
                      title: `Overrides the default ${contentTypeFor(request.body.type)}`,
                    })}
                  >
                    <span className="sp-label whitespace-nowrap">Content-Type</span>
                    <span className="text-sp-text">
                      {headerContentType ?? contentTypeFor(request.body.type)}
                    </span>
                    {headerContentType && <span className="text-sp-dim">(from header)</span>}
                  </div>
                )}
              </div>
            </div>

            <div
              className={cn(
                bodyFrameClass(request.body.type),
                // Let the code editor fill the panel; content-sized body types
                // (empty state, form-data list, binary picker) stay natural height.
                bodyFills && 'flex-1 min-h-0'
              )}
            >
              <RequestBodyEditor
                body={request.body}
                onBodyTypeChange={handlers.changeBodyType}
                onBodyContentChange={handlers.changeBodyContent}
                onFormDataChange={handlers.changeFormData}
                onUrlEncodedChange={handlers.changeUrlEncoded}
                url={request.url}
                {...(request.graphqlSchema ? { graphqlSchema: request.graphqlSchema } : {})}
                {...(request.body.graphqlVariables !== undefined
                  ? { graphqlVariables: request.body.graphqlVariables }
                  : {})}
                onGraphQLVariablesChange={handlers.changeGraphQLVariables}
              />
            </div>

            {(Boolean(bodyBytes) || variableList.length > 0) && (
              <div className="flex items-center justify-between gap-2 px-1 pt-1">
                <div className="flex items-center gap-2 text-sp-11 text-sp-muted font-mono tabular-nums">
                  {bodyBytes !== undefined && <span>{formatBytes(bodyBytes)}</span>}
                </div>
                {variableList.length > 0 && (
                  <div className="flex items-center gap-1 flex-wrap">
                    <span className="sp-label">Vars</span>
                    {variableList.map((v) => {
                      const unresolved = getVarStatus(v) === 'unresolved';
                      return (
                        <span
                          key={v}
                          className={cn(
                            'font-mono text-sp-11',
                            unresolved ? 'sp-variable-unresolved' : 'sp-variable'
                          )}
                          title={unresolved ? `Unresolved variable: ${v}` : undefined}
                        >
                          {`{{${v}}}`}
                        </span>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {activeTab === 'auth' && <AuthTab request={request} onChange={handlers.changeAuth} />}

        {activeTab === 'scripts' && (
          <div className="p-3 h-full">
            <ScriptsEditor
              fill
              preRequestScript={request.preRequestScript || ''}
              testScript={request.testScript || ''}
              onPreRequestScriptChange={handlers.changePreRequestScript}
              onTestScriptChange={handlers.changeTestScript}
              responseVariables={request.responseVariables}
              onResponseVariablesChange={handlers.changeResponseVariables}
            />
          </div>
        )}

        {activeTab === 'settings' && (
          <div className="p-3">
            <RequestSettingsEditor
              // Per-request: the certificate pickers keep file names in local state.
              key={request.id}
              settings={request.settings}
              globalSettings={globalSettings}
              onSettingsChange={handlers.changeSettings}
              onToggleOverride={handlers.toggleSettingsOverride}
              onProxyOverrideChange={handlers.changeProxyOverride}
            />
          </div>
        )}
      </SubTabPanel>
    </div>
  );
}
