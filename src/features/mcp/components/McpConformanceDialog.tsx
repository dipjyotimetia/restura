import type { McpConformanceReport, McpSampleCallMode } from '@shared/protocol/mcp-conformance';
import {
  conformanceReportToJson,
  conformanceReportToMarkdown,
} from '@shared/protocol/mcp-conformance-report';
import { isDestructiveTool, mcpToolDisplayName } from '@shared/protocol/mcp-tool-descriptor';
import { useState } from 'react';
import { ShowMore } from '@/components/shared/ShowMore';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { HelpTip } from '@/components/ui/spatial';
import {
  type McpConformanceRunInput,
  type McpConformanceRunResult,
  runMcpConformanceReport,
} from '@/features/mcp/lib/mcpConformance';
import { isElectron } from '@/lib/shared/platform';
import { cn } from '@/lib/shared/utils';
import type { McpToolDescriptor } from '@/types';
import { McpToolUseBench } from './McpToolUseBench';

/** The connection's endpoint, or why its configured auth can't be applied to a probe. */
export type McpConformanceEndpoint =
  Pick<McpConformanceRunInput, 'url' | 'transport' | 'headers' | 'auth'> | { error: string };

interface McpConformanceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Resolve the connection's current endpoint (variables substituted) at run
   * time. An `error` fails the run closed — never probe anonymously when the
   * connection has auth configured.
   */
  getEndpoint: () => McpConformanceEndpoint;
  /** Tools discovered on the live connection, if any (drives the sample-call picker). */
  tools: McpToolDescriptor[];
  /** Injectable for tests. */
  run?: (input: McpConformanceRunInput) => Promise<McpConformanceRunResult>;
}

const SAMPLE_OPTIONS: Array<{ value: McpSampleCallMode; label: string }> = [
  { value: 'off', label: 'No tools' },
  { value: 'read-only', label: 'Tools the server marks read-only' },
  { value: 'selected', label: 'Read-only tools and the ones I choose' },
];

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

const SEVERITY_STYLE = {
  error: 'text-danger',
  warning: 'text-warning',
  info: 'text-sp-muted',
} as const;

function ReportView({ report }: { report: McpConformanceReport }) {
  const { errors, warnings, info } = report.summary;
  const differences = report.findings.filter((f) => f.era === 'cross-era').length;
  return (
    <div className="flex flex-col gap-3 text-sp-12" data-testid="conformance-report">
      <p className="text-sp-13 font-medium text-sp-text">
        {[count(errors, 'error'), count(warnings, 'warning'), count(info, 'note')].join(', ')}
      </p>
      <table className="w-full text-left">
        <thead>
          <tr className="sp-label">
            <th>Protocol</th>
            <th>Status</th>
            <th>Version</th>
            <th>Tools</th>
            <th>Resources</th>
            <th>Prompts</th>
          </tr>
        </thead>
        <tbody>
          {report.eras.map((e) => (
            <tr key={e.era} className="font-mono">
              <td>{e.era}</td>
              <td>{e.status}</td>
              <td>{e.protocolVersion ?? '-'}</td>
              <td>{e.listing.tools.length}</td>
              <td>{e.listing.resources.length}</td>
              <td>{e.listing.prompts.length}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {report.diff ? (
        <p data-testid="conformance-diff">
          {count(differences, 'difference')} between the legacy and the modern protocol.
        </p>
      ) : (
        <p className="text-sp-muted">
          The protocols can be compared only when the server answers in both.
        </p>
      )}
      {report.findings.length > 0 && (
        <ul className="flex flex-col gap-1" aria-label="Findings">
          <ShowMore items={[...report.findings.entries()]} limit={20}>
            {([i, f]) => (
              <li key={i} className="[overflow-wrap:anywhere]">
                <span className={cn('mr-2 font-medium', SEVERITY_STYLE[f.severity])}>
                  {f.severity}
                </span>
                <span className="mr-2 text-sp-muted">{f.era}</span>
                {f.subject && <code className="mr-2 font-mono text-sp-11-5">{f.subject}</code>}
                {f.message}
              </li>
            )}
          </ShowMore>
        </ul>
      )}
      <div className="flex gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            download('mcp-conformance.md', conformanceReportToMarkdown(report), 'text/markdown')
          }
        >
          Export Markdown
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            download('mcp-conformance.json', conformanceReportToJson(report), 'application/json')
          }
        >
          Export JSON
        </Button>
      </div>
    </div>
  );
}

/** MCP era/conformance report (#911): run, review and export. */
export function McpConformanceDialog({
  open,
  onOpenChange,
  getEndpoint,
  tools,
  run = runMcpConformanceReport,
}: McpConformanceDialogProps) {
  const [mode, setMode] = useState<McpSampleCallMode>('off');
  const [approved, setApproved] = useState<Set<string>>(new Set());
  const [errorProbes, setErrorProbes] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<McpConformanceReport | null>(null);

  // Destructive tools are never offered: the engine refuses them regardless.
  const candidates = tools.filter(
    (t) => t.annotations?.readOnlyHint !== true && !isDestructiveTool(t)
  );

  const handleRun = async () => {
    setRunning(true);
    setError(null);
    setReport(null);
    const endpoint = getEndpoint();
    if ('error' in endpoint) {
      setRunning(false);
      setError(endpoint.error);
      return;
    }
    const result = await run({
      ...endpoint,
      sampleCalls: mode,
      approvedTools: mode === 'selected' ? [...approved] : [],
      ...(errorProbes ? { errorProbes: true } : {}),
    });
    setRunning(false);
    if (result.ok) setReport(result.report);
    else setError(result.error);
  };

  const toggle = (name: string) =>
    setApproved((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-auto">
        <DialogHeader>
          <DialogTitle>MCP conformance report</DialogTitle>
          <DialogDescription>
            Checks the server in the legacy and the modern (2026-07-28) MCP protocol.
            {!isElectron() &&
              ' The web app checks only the legacy one. Use the desktop app or the CLI for both.'}
          </DialogDescription>
        </DialogHeader>

        <fieldset className="flex flex-col gap-1.5">
          <legend className="sp-label mb-1">Tools to call</legend>
          {SAMPLE_OPTIONS.map((o) => (
            <label key={o.value} className="flex items-center gap-2 text-sp-12">
              <input
                type="radio"
                name="conformance-sample-mode"
                checked={mode === o.value}
                onChange={() => setMode(o.value)}
              />
              {o.label}
            </label>
          ))}
          {mode === 'selected' && (
            <div className="ml-6 mt-1 flex flex-col gap-1" aria-label="Tools to call">
              {candidates.length === 0 ? (
                <p className="text-sp-12 text-sp-muted">
                  {tools.length === 0 ? 'Connect to the server first.' : 'No other tools to call.'}
                </p>
              ) : (
                <ShowMore items={candidates} limit={20}>
                  {(t) => (
                    <label key={t.name} className="flex items-center gap-2 text-sp-12 font-mono">
                      <input
                        type="checkbox"
                        checked={approved.has(t.name)}
                        onChange={() => toggle(t.name)}
                      />
                      {mcpToolDisplayName(t)}
                    </label>
                  )}
                </ShowMore>
              )}
            </div>
          )}
          {mode !== 'off' && (
            <p className="text-sp-12 text-warning">
              The tools run with minimal arguments. Read-only is the server's own claim and is not
              verified. Tools marked destructive are never called.
            </p>
          )}
        </fieldset>

        <div className="flex items-center gap-1 text-sp-12">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={errorProbes}
              onChange={(e) => setErrorProbes(e.target.checked)}
            />
            Check error handling
          </label>
          <HelpTip label="error handling">
            Calls a tool that does not exist and asks for an unknown task. If tools may be called,
            it also calls them without their required arguments.
          </HelpTip>
        </div>

        <div>
          <Button variant="cta" size="cta" onClick={handleRun} loading={running}>
            Run conformance check
          </Button>
        </div>

        {error && (
          <div role="alert" className="text-sp-12 text-danger">
            {error}
          </div>
        )}
        {report && <ReportView report={report} />}
        <McpToolUseBench tools={tools} />
      </DialogContent>
    </Dialog>
  );
}
