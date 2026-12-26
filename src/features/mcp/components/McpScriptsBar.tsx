import { HelpTip } from '@/components/ui/spatial';
import { ScriptsDrawer } from '@/features/scripts/components/ScriptsDrawer';
import type { McpRequest } from '@/types';

interface McpScriptsBarProps {
  request: McpRequest;
  onChange: (patch: Partial<McpRequest>) => void;
}

/**
 * Scripts for an MCP tab (#899): they run around each tool call, prompt get
 * and resource read made from the tab (`useMcpScriptedCall`), as they do in a
 * collection run, and the last call's test results show here.
 */
export function McpScriptsBar({ request, onChange }: McpScriptsBarProps) {
  return (
    <ScriptsDrawer
      preRequestScript={request.preRequestScript ?? ''}
      testScript={request.testScript ?? ''}
      onPreRequestScriptChange={(preRequestScript) => onChange({ preRequestScript })}
      onTestScriptChange={(testScript) => onChange({ testScript })}
      hint={
        <HelpTip label="scripts">
          Scripts run with each tool call, prompt and resource read made from this tab.
        </HelpTip>
      }
    />
  );
}

export default McpScriptsBar;
