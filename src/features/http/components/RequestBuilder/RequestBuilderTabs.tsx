'use client';

import { hasResponseVariables } from '@shared/scripts/response-variable-rows';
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
import { formatJsonBody } from '@/features/http/lib/formatJsonBody';
import { unsentHeaderReason } from '@/features/http/lib/unsentHeaders';
import ScriptsEditor from '@/features/scripts/components/ScriptsEditor';
import { useVariableStatus } from '@/hooks/useVariableStatus';
import { cn } from '@/lib/shared/utils';
import type { AppSettings, BodyType, HttpRequest } from '@/types';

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

const BODY_OPTIONS: ReadonlyArray<{ value: BodyType; label: string }> = [
  { value: 'none', label: 'None' },
  { value: 'json', label: 'JSON' },
  { value: 'form-data', label: 'Form data' },
  { value: 'x-www-form-urlencoded', label: 'URL-encoded' },
  { value: 'graphql', label: 'GraphQL' },
  { value: 'text', label: 'Text' },
  { value: 'xml', label: 'XML' },
  { value: 'binary', label: 'File' },
];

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

function hasScripts(request: HttpRequest): boolean {
  return Boolean(
    request.preRequestScript?.trim() || request.testScript?.trim() || hasResponseVariables(request)
  );
}

/**
 * The well under the body editor. The empty state sits on the pane itself, and
 * the GraphQL editor draws its own two wells.
 */
function bodyFrameClass(type: BodyType): string {
  if (type === 'none') return 'flex-1 flex items-center justify-center';
  if (type === 'graphql') return '-mx-3 -mt-2';
  return 'rounded-sp-card bg-sp-code overflow-hidden';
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
  const scripted = hasScripts(request);
  const hasBody = request.body.type !== 'none';
  // An inherited auth still goes out with the request, so mark it too.
  const hasAuth = request.auth.type !== 'none' || inheritedAuth !== undefined;
  const hasSettingsOverride = request.settings !== undefined;
  const headerContentType = userContentType(request.headers);
  const tabs = useMemo((): Array<SubTab<SubTabKey>> => {
    return [
      { value: 'params', label: 'Params', count: paramsCount },
      { value: 'headers', label: 'Headers', count: headersCount },
      { value: 'body', label: 'Body', ...(hasBody && { dot: true, title: 'Has a body' }) },
      { value: 'auth', label: 'Auth', ...(hasAuth && { dot: true, title: 'Uses auth' }) },
      {
        value: 'scripts',
        label: 'Scripts',
        ...(scripted && { dot: true, title: 'Has scripts' }),
      },
      {
        value: 'settings',
        label: 'Settings',
        ...(hasSettingsOverride && { dot: true, title: 'Uses custom settings' }),
      },
    ];
  }, [paramsCount, headersCount, hasBody, hasAuth, scripted, hasSettingsOverride]);

  const bodyFills = bodyEditorFills(request.body.type);
  const pathVariableRows = usePathVariableRows(request.url, request.pathVariables);

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <SubTabBar<SubTabKey> tabs={tabs} value={activeTab} onChange={onTabChange} />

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
            footerAction={<CookiesButton />}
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
              {request.body.type === 'json' && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!request.body.raw?.trim()}
                  onClick={() => {
                    const formatted = formatJsonBody(request.body.raw ?? '');
                    if (formatted === null) toast.error('The body isn’t valid JSON');
                    else handlers.changeBodyContent(formatted);
                  }}
                >
                  Format JSON
                </Button>
              )}
            </div>
            {hasBody && headerContentType && (
              <p data-testid="body-content-type" className="text-sp-12 text-sp-muted">
                Content-Type set by header:{' '}
                <span className="font-mono text-sp-text">{headerContentType}</span>
              </p>
            )}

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
