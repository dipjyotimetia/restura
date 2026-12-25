'use client';

import { useEffect, useMemo, useState } from 'react';
import { withErrorBoundary } from '@/components/shared/ErrorBoundary';
import { TargetBarPortal } from '@/components/shared/TargetBarSlot';
import { Floater } from '@/components/ui/spatial';
import UrlBar from '@/features/http/components/UrlBar';
import { useHttpRequestPage } from '@/features/http/hooks/useHttpRequestPage';
import { consumeAutoSend } from '@/features/http/lib/autoSend';
import { SEND_AND_DOWNLOAD_EVENT } from '@/features/http/lib/savedDownload';
import { findUnresolvedVariables } from '@/features/http/lib/unresolvedVariables';
import { buildDisplayUrl } from '@/features/http/lib/urlQuery';
import { useVariableStatus } from '@/hooks/useVariableStatus';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { isKeyPress } from '@/lib/shared/ime';
import { lazyComponent } from '@/lib/shared/lazyComponent';
import { isEventInsideModal, isModalOpen } from '@/lib/shared/modal';
import { isAppleBrowser, isMac } from '@/lib/shared/platform';
import { useRequestStore } from '@/store/useRequestStore';
import { useUiStore } from '@/store/useUiStore';
import { RequestBuilderTabs } from './RequestBuilderTabs';
import { type SubTabKey, subTabForShortcut } from './subTabShortcut';

const CodeGeneratorDialog = lazyComponent(
  () => import('@/features/http/components/CodeGeneratorDialog')
);
const LoadTestDialog = lazyComponent(
  () => import('@/features/load-testing/components/LoadTestDialog')
);

function RequestBuilder() {
  const { httpRequest, isLoading, globalSettings, handlers, counts } = useHttpRequestPage();
  const { sendRequest, downloadRequest } = handlers;
  const [activeTab, setActiveTab] = useState<SubTabKey>('params');
  const getVarStatus = useVariableStatus();
  const unresolvedVariables = useMemo(
    () => (httpRequest ? findUnresolvedVariables(httpRequest, getVarStatus) : []),
    [httpRequest, getVarStatus]
  );
  // Code-gen open state lives in the UI store so the command palette can open
  // it from outside this subtree. Reset on unmount so it can't reopen stale
  // when switching protocols.
  const codeGenOpen = useUiStore((s) => s.codeGenOpen);
  const setCodeGenOpen = useUiStore((s) => s.setCodeGenOpen);
  const loadTestOpen = useUiStore((s) => s.loadTestOpen);
  const loadTestSetup = useUiStore((s) => s.loadTestSetup);
  const setLoadTestOpen = useUiStore((s) => s.setLoadTestOpen);
  useEffect(
    () => () => {
      setCodeGenOpen(false);
      setLoadTestOpen(false);
    },
    [setCodeGenOpen, setLoadTestOpen]
  );

  // Alt+1..6 sub-tab jump
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // On a Mac, Option with a digit types a character.
      const typing =
        e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
      if (typing && (isMac() || isAppleBrowser())) return;
      const tab = subTabForShortcut(e);
      if (tab && !isModalOpen()) {
        e.preventDefault();
        setActiveTab(tab);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // One-shot send queued before this builder mounted (first-run live demo).
  const activeTabId = useRequestStore((s) => s.activeTabId);
  useEffect(() => {
    if (httpRequest && consumeAutoSend(activeTabId)) void sendRequest();
  }, [activeTabId, httpRequest, sendRequest]);

  // Cmd/Ctrl + Enter send (cancels instead while a request is in flight)
  const { cancelRequest } = handlers;
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Skip keystrokes another handler (AI composer, modal) already consumed.
      if (
        (e.metaKey || e.ctrlKey) &&
        isKeyPress(e, 'Enter') &&
        !e.defaultPrevented &&
        !isEventInsideModal(e)
      ) {
        e.preventDefault();
        if (isLoading) cancelRequest();
        else sendRequest();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sendRequest, cancelRequest, isLoading]);

  // The response panel offers it when a response was over the size limit.
  useEffect(() => {
    window.addEventListener(SEND_AND_DOWNLOAD_EVENT, downloadRequest);
    return () => window.removeEventListener(SEND_AND_DOWNLOAD_EVENT, downloadRequest);
  }, [downloadRequest]);

  if (!httpRequest) return null;

  return (
    <div className="flex-1 flex flex-col min-h-0 p-pane gap-pane relative z-30">
      {/* Full width above the request/response split (RequestWorkspace hosts it). */}
      <TargetBarPortal>
        <UrlBar
          // Remount per request so a half-typed draft never leaks across tabs.
          key={httpRequest.id}
          method={httpRequest.method}
          url={buildDisplayUrl(httpRequest.url, httpRequest.params)}
          isLoading={isLoading}
          onMethodChange={handlers.changeMethod}
          onUrlChange={handlers.changeUrl}
          onPasteCurl={handlers.importCurl}
          onSend={handlers.sendRequest}
          {...(hasCapability('http.sendAndDownload') ? { onDownload: downloadRequest } : {})}
          onCancel={handlers.cancelRequest}
          onOpenCodeGen={() => setCodeGenOpen(true)}
          unresolvedVariables={unresolvedVariables}
        />
      </TargetBarPortal>

      {httpRequest.description && (
        <p
          className="px-3 -mt-1 text-sp-11 text-sp-dim whitespace-pre-wrap line-clamp-3"
          title={httpRequest.description}
        >
          {httpRequest.description}
        </p>
      )}

      {codeGenOpen && (
        <CodeGeneratorDialog
          open={codeGenOpen}
          onOpenChange={setCodeGenOpen}
          request={httpRequest}
        />
      )}

      {loadTestOpen && (
        <LoadTestDialog
          open={loadTestOpen}
          onClose={() => setLoadTestOpen(false)}
          setup={loadTestSetup}
          request={httpRequest}
        />
      )}

      <Floater
        radius="panel"
        elevation="float"
        className="@container flex-1 flex flex-col min-h-0 overflow-hidden"
      >
        <RequestBuilderTabs
          request={httpRequest}
          activeTab={activeTab}
          onTabChange={setActiveTab}
          globalSettings={globalSettings}
          counts={counts}
          handlers={handlers}
        />
      </Floater>
    </div>
  );
}

export default withErrorBoundary(RequestBuilder);
