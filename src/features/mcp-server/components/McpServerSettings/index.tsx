/**
 * Settings → MCP Server. Everything an agent can see or do is decided here:
 * the on/off switch, the approval mode, per-collection and per-environment
 * access, and the activity log with Undo. Also shows copy-ready configs for
 * Claude Code, Codex and Claude Desktop.
 */

import { setHistoryConsent } from '@shared/mcp-server/consent';
import type { McpApprovalMode } from '@shared/mcp-server/settings';
import { type ReactNode, useEffect } from 'react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { ToggleField } from '@/components/ui/spatial';
import {
  getFreshMcpServerSettings,
  updateMcpConsentFresh,
  updateMcpServerSettingsFresh,
  useMcpServerSettings,
} from '../../lib/settings';
import { useMcpServerRuntimeStore } from '../../store/useMcpServerRuntimeStore';
import { AccessGroups } from './AccessGroups';
import { ActivityLog } from './ActivityLog';
import { ConnectAgent } from './ConnectAgent';
import type { SettingsPrimitives } from './primitives';

export interface McpServerSettingsProps extends SettingsPrimitives {
  Header: (props: { title: string }) => ReactNode;
}

export function McpServerSettings({ Header, Group, Row }: McpServerSettingsProps) {
  const settings = useMcpServerSettings();
  // Show (and edit on top of) the newest settings, even if another window
  // changed them since this one last looked.
  useEffect(() => {
    void getFreshMcpServerSettings();
  }, []);
  const status = useMcpServerRuntimeStore((s) => s.status);
  const lastError = useMcpServerRuntimeStore((s) => s.lastError);

  return (
    <>
      <Header title="MCP server" />

      <Group>
        <Row
          label="Enable MCP server"
          note={
            status.running ? (
              <span data-testid="mcp-server-status">Listening on 127.0.0.1:{status.port}</span>
            ) : (
              lastError && <span className="text-danger">{lastError}</span>
            )
          }
          control={
            <ToggleField
              checked={settings.enabled}
              onChange={(value) => void updateMcpServerSettingsFresh({ enabled: value })}
              ariaLabel="Enable MCP server"
            />
          }
        />
        <Row
          label="Approvals"
          note="Deletes, sends and scripts always ask."
          control={
            <Select
              value={settings.approvalMode}
              onValueChange={(v) =>
                void updateMcpServerSettingsFresh({ approvalMode: v as McpApprovalMode })
              }
            >
              <SelectTrigger className="h-7 w-[190px] text-xs" aria-label="Approval mode">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ask-every-change" className="text-xs">
                  Ask for every change
                </SelectItem>
                <SelectItem value="auto-approve-edits" className="text-xs">
                  Auto-approve edits
                </SelectItem>
              </SelectContent>
            </Select>
          }
        />
        <Row
          label="Redact responses"
          {...(settings.redactResponseBodies
            ? {
                help: 'Masks credential headers, token-like fields and JWTs in responses sent to agents.',
              }
            : {
                note: (
                  <span className="text-warning">
                    Responses are sent to agents with any tokens and credentials in them.
                  </span>
                ),
              })}
          control={
            <ToggleField
              checked={settings.redactResponseBodies}
              onChange={(value) =>
                void updateMcpServerSettingsFresh({ redactResponseBodies: value })
              }
              ariaLabel="Redact responses sent to agents"
            />
          }
        />
        <Row
          label="Request history"
          help="Agents can read the URL, status and timing of past requests."
          control={
            <ToggleField
              checked={settings.consent.historyLevel === 'read-only'}
              onChange={(value) =>
                void updateMcpConsentFresh((c) =>
                  setHistoryConsent(c, value ? 'read-only' : 'hidden')
                )
              }
              ariaLabel="Share request history with agents"
            />
          }
        />
      </Group>

      <AccessGroups settings={settings} Group={Group} Row={Row} />
      <ConnectAgent Group={Group} />
      <ActivityLog Group={Group} />
    </>
  );
}
