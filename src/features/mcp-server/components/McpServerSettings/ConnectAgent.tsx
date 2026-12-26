/**
 * Copy-ready agent configs (Settings → MCP Server). The command comes from
 * main (`agentLaunchCommand`), which knows the stable path for this install:
 * the AppImage / portable launcher, or the dev entry for an unpackaged build.
 */

import { useState } from 'react';
import { toast } from 'sonner';
import { useShallow } from 'zustand/react/shallow';
import { Button } from '@/components/ui/button';
import { Segmented } from '@/components/ui/spatial';
import { type AgentLaunch, useMcpServerRuntimeStore } from '../../store/useMcpServerRuntimeStore';
import { startMcpControlServer } from '../McpControlBridge';
import { CopyBlock, type SettingsPrimitives } from './primitives';

/** Seconds an agent should wait for a tool call: approvals can take minutes. */
export const AGENT_TOOL_TIMEOUT_SEC = 600;

export function shellQuote(value: string): string {
  return /^[A-Za-z0-9_./:@=-]+$/.test(value) ? value : `"${value.replace(/(["\\$`])/g, '\\$1')}"`;
}

export function agentConfigs(launch: AgentLaunch) {
  const env = Object.entries(launch.env ?? {});
  const claudeCode = [
    'claude mcp add restura',
    ...env.map(([k, v]) => `-e ${shellQuote(`${k}=${v}`)}`),
    '--',
    shellQuote(launch.command),
    ...launch.args.map(shellQuote),
  ].join(' ');
  const codex = [
    '[mcp_servers.restura]',
    `command = ${JSON.stringify(launch.command)}`,
    `args = ${JSON.stringify(launch.args)}`,
    // Approvals wait for the user; Codex's default per-tool timeout is short.
    `tool_timeout_sec = ${AGENT_TOOL_TIMEOUT_SEC}`,
    ...(env.length > 0
      ? [`env = { ${env.map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join(', ')} }`]
      : []),
  ].join('\n');
  const claudeDesktop = JSON.stringify(
    {
      mcpServers: {
        restura: {
          command: launch.command,
          args: launch.args,
          ...(env.length > 0 ? { env: Object.fromEntries(env) } : {}),
        },
      },
    },
    null,
    2
  );
  return { claudeCode, codex, claudeDesktop };
}

type AgentChoice = 'claude-code' | 'codex' | 'claude-desktop' | 'http';

export function ConnectAgent({ Group }: Pick<SettingsPrimitives, 'Group'>) {
  const { status, token, launch } = useMcpServerRuntimeStore(
    useShallow((s) => ({ status: s.status, token: s.token, launch: s.launch }))
  );
  const [picked, setPicked] = useState<AgentChoice>('claude-code');
  const [showToken, setShowToken] = useState(false);
  const configs = agentConfigs(launch ?? { command: '/path/to/Restura', args: ['--mcp-server'] });
  const httpCommand =
    status.url && token
      ? `claude mcp add --transport http restura ${status.url} --header "Authorization: Bearer ${
          showToken ? token : '<token>'
        }"`
      : null;
  // The HTTP address goes away with the server.
  const choice = picked === 'http' && !httpCommand ? 'claude-code' : picked;

  return (
    <Group
      label="Connect an agent"
      help="An approval can take a while, so give the agent a long tool timeout. The Codex config sets one."
    >
      <div className="space-y-3 pt-2">
        {launch?.warning && (
          <p className="text-sp-12 text-warning" role="alert">
            {launch.warning}
          </p>
        )}
        <p className="text-sp-12 text-sp-muted">Keep Restura open while the agent works.</p>
        <Segmented<AgentChoice>
          ariaLabel="Agent"
          value={choice}
          onChange={setPicked}
          className="max-sm:flex-wrap"
          options={[
            { value: 'claude-code', label: 'Claude Code' },
            { value: 'codex', label: 'Codex' },
            { value: 'claude-desktop', label: 'Claude Desktop' },
            ...(httpCommand
              ? [{ value: 'http' as const, label: 'Claude Code over HTTP (advanced)' }]
              : []),
          ]}
        />
        {choice === 'claude-code' && (
          <CopyBlock
            copyLabel="Copy command"
            text={configs.claudeCode}
            testId="mcp-config-claude-code"
          />
        )}
        {choice === 'codex' && (
          <CopyBlock copyLabel="Copy config" file="~/.codex/config.toml" text={configs.codex} />
        )}
        {choice === 'claude-desktop' && (
          <CopyBlock
            copyLabel="Copy config"
            file="claude_desktop_config.json"
            text={configs.claudeDesktop}
          />
        )}
        {choice === 'http' && httpCommand && (
          <>
            <CopyBlock copyLabel="Copy command" text={httpCommand} />
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="ghost" size="sm" onClick={() => setShowToken((v) => !v)}>
                {showToken ? 'Hide token' : 'Show token'}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  void startMcpControlServer().then(() =>
                    toast.success('New token created. Reconnect HTTP clients.')
                  );
                }}
              >
                Create new token
              </Button>
              <span className="text-sp-12 text-sp-muted">
                The HTTP token changes each time the server starts.
              </span>
            </div>
          </>
        )}
      </div>
    </Group>
  );
}
