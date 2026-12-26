import { RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { TargetBarIconButton } from '@/components/shared/TargetBarIconButton';
import { Button } from '@/components/ui/button';
import { McpImportDialog } from '@/features/mcp/components/McpImportDialog';
import type { McpConnection } from '@/features/mcp/store/useMcpStore';

interface McpPaneActionsProps {
  connection: Pick<McpConnection, 'status' | 'transport' | 'url'>;
  onRefresh: () => Promise<void>;
  /** Open the era/conformance report (#911). */
  onConformance: () => void;
  /** Actions on the live session (ping, log level), shown while connected. */
  sessionActions?: ReactNode;
  /** A server prompt is open: keep the import dialog out of its way. */
  prompting?: boolean;
}

/** What acts on the server as a whole, at the end of the pane's tab row. */
export function McpPaneActions({
  connection,
  onRefresh,
  onConformance,
  sessionActions,
  prompting = false,
}: McpPaneActionsProps) {
  return (
    <>
      {connection.status === 'connected' && (
        <>
          {sessionActions}
          <TargetBarIconButton
            onClick={() => void onRefresh()}
            label="Reload tools"
            title="Reload tools, resources and prompts"
            icon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          />
        </>
      )}
      <McpImportDialog hidden={prompting} />
      {connection.transport !== 'stdio' && (
        <Button
          variant="ghost"
          size="sm"
          onClick={onConformance}
          disabled={!connection.url.trim() || connection.status === 'connecting'}
          title="Check how the server follows the MCP specification"
        >
          Conformance
        </Button>
      )}
    </>
  );
}
