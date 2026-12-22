import { type ReactNode, useMemo } from 'react';
import { ErrorBoundary, TabErrorScopeContext } from '@/components/shared/ErrorBoundary';
import { PaneSwitch } from '@/components/shared/PaneSwitch';
import ResizableLayout from '@/components/shared/ResizableLayout';
import ResponseViewer from '@/components/shared/ResponseViewer';
import { TargetBarHost } from '@/components/shared/TargetBarSlot';
import RequestBuilder from '@/features/http/components/RequestBuilder';
import { usePhoneWorkspace } from '@/hooks/useNarrowWorkspace';
import { lazyComponent } from '@/lib/shared/lazyComponent';
import { cn } from '@/lib/shared/utils';
import { useRequestStore } from '@/store/useRequestStore';
import type { RequestMode } from '@/types';

// HTTP is the default mode and remains eager. Each alternate protocol stays
// behind its own dynamic import so its client and transitive dependencies load
// only after a user selects that workspace mode.
const GrpcRequestBuilder = lazyComponent(
  () => import('@/features/grpc/components/GrpcRequestBuilder')
);
const GrpcResponsePanel = lazyComponent(
  () => import('@/features/grpc/components/GrpcResponsePanel')
);
const GraphQLRequestBuilder = lazyComponent(
  () => import('@/features/graphql/components/GraphQLRequestBuilder')
);
const WebSocketClient = lazyComponent(
  () => import('@/features/websocket/components/WebSocketClient')
);
const SocketIOClient = lazyComponent(() => import('@/features/socketio/components/SocketIOClient'));
const SseClient = lazyComponent(() => import('@/features/sse/components/SseClient'));
const McpRequestBuilder = lazyComponent(
  () => import('@/features/mcp/components/McpRequestBuilder')
);
const McpResultPanel = lazyComponent(() => import('@/features/mcp/components/McpResultPanel'));
const KafkaClient = lazyComponent(() => import('@/features/kafka/components/KafkaClient'));
const MqttClient = lazyComponent(() => import('@/features/mqtt/components/MqttClient'));

/**
 * Per-tab crash containment for every workspace. The fallback offers "Close
 * this tab" since retrying a deterministic render crash just crashes again;
 * switching tabs clears the error. Builders that wrap themselves in
 * `withErrorBoundary` pick up the same reset key and close action through
 * `TabErrorScopeContext`, so their inner boundary doesn't stick across tabs.
 */
function TabErrorBoundary({ children }: { children: ReactNode }) {
  const activeTabId = useRequestStore((s) => s.activeTabId);
  const closeTab = useRequestStore((s) => s.closeTab);
  const scope = useMemo(
    () => ({
      resetKey: activeTabId,
      ...(activeTabId ? { onCloseTab: () => closeTab(activeTabId) } : {}),
    }),
    [activeTabId, closeTab]
  );
  return (
    <TabErrorScopeContext.Provider value={scope}>
      <ErrorBoundary resetKey={scope.resetKey} onCloseTab={scope.onCloseTab}>
        {children}
      </ErrorBoundary>
    </TabErrorScopeContext.Provider>
  );
}

interface RequestWorkspaceProps {
  mode: RequestMode;
  orientation: 'horizontal' | 'vertical';
  split: number;
  onSplitChange: (split: number) => void;
}

/**
 * HTTP, gRPC, GraphQL and MCP render their target bar (URL + primary action)
 * through `TargetBarPortal` into a `TargetBarHost` slot, so it spans the full
 * width above the request/response split like WebSocket / SSE.
 */
export function RequestWorkspace(props: RequestWorkspaceProps) {
  return (
    <TabErrorBoundary>
      <WorkspaceForMode {...props} />
    </TabErrorBoundary>
  );
}

/** Same outer margin as the request card, so the two panes line up on every edge. */
function ResponsePane({
  orientation,
  children,
}: {
  orientation: RequestWorkspaceProps['orientation'];
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        'h-full min-h-0 pb-3 pr-3 max-sm:pt-2.5 short:pt-2.5',
        orientation === 'horizontal' ? 'pt-3' : 'pl-3'
      )}
    >
      {children}
    </div>
  );
}

/** Side by side or stacked; on a phone, one pane at a time. */
function WorkspacePanes({
  children,
  ...split
}: Omit<RequestWorkspaceProps, 'mode'> & { children: [ReactNode, ReactNode] }) {
  const isPhone = usePhoneWorkspace();
  if (isPhone) return <PaneSwitch>{children}</PaneSwitch>;
  return (
    <ResizableLayout {...split} gutter>
      {children}
    </ResizableLayout>
  );
}

function WorkspaceForMode({ mode, orientation, split, onSplitChange }: RequestWorkspaceProps) {
  const splitProps = { orientation, split, onSplitChange };

  switch (mode) {
    case 'http':
      return (
        <TargetBarHost>
          <WorkspacePanes {...splitProps}>
            <RequestBuilder />
            <ResponsePane orientation={orientation}>
              <ResponseViewer />
            </ResponsePane>
          </WorkspacePanes>
        </TargetBarHost>
      );
    case 'grpc':
      return (
        <TargetBarHost>
          <WorkspacePanes {...splitProps}>
            <GrpcRequestBuilder />
            <ResponsePane orientation={orientation}>
              <GrpcResponsePanel />
            </ResponsePane>
          </WorkspacePanes>
        </TargetBarHost>
      );
    case 'graphql':
      return (
        <TargetBarHost>
          <WorkspacePanes {...splitProps}>
            <GraphQLRequestBuilder />
            <ResponsePane orientation={orientation}>
              <ResponseViewer protocol="graphql" />
            </ResponsePane>
          </WorkspacePanes>
        </TargetBarHost>
      );
    case 'websocket':
      return <WebSocketClient />;
    case 'socketio':
      return <SocketIOClient />;
    case 'sse':
      return <SseClient />;
    case 'mcp':
      return (
        <TargetBarHost>
          <WorkspacePanes {...splitProps}>
            <McpRequestBuilder />
            <ResponsePane orientation={orientation}>
              <McpResultPanel />
            </ResponsePane>
          </WorkspacePanes>
        </TargetBarHost>
      );
    case 'kafka':
      return <KafkaClient />;
    case 'mqtt':
      return <MqttClient />;
    default: {
      // Panes are React and stay lazy here, not on the mode descriptor. Adding a
      // RequestMode without a case fails to compile; a stale persisted value
      // still renders nothing at runtime.
      const unhandled: never = mode;
      void unhandled;
      return null;
    }
  }
}
