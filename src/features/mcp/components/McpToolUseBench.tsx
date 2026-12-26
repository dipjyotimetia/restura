import { MAX_AGENT_TOOLS_PER_CALL } from '@shared/agent-lab';
import {
  generateToolUseProbes,
  scoreToolUse,
  type ToolUseBenchModel,
  type ToolUseBenchReport,
  type ToolUseProbe,
} from '@shared/ai-lab/mcpToolUseBench';
import { X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { HelpTip } from '@/components/ui/spatial';
import { buildModelOptions } from '@/features/ai-lab/lib/modelOptions';
import { useAiLabStore } from '@/features/ai-lab/store/useAiLabStore';
import type { AiLabProviderConfig } from '@/features/ai-lab/types';
import { desktopToolUseModel } from '@/features/mcp/lib/toolUseModel';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { occurrenceKeys } from '@/lib/shared/occurrenceKeys';
import type { McpToolDescriptor } from '@/types';

interface McpToolUseBenchProps {
  tools: McpToolDescriptor[];
  /** Injectable for tests. */
  makeModel?: (cfg: AiLabProviderConfig, model: string) => ToolUseBenchModel;
}

const pct = (v: number | null) => (v === null ? '–' : `${Math.round(v * 100)}%`);

const OUTCOME_LABEL = {
  correct: 'right tool',
  'wrong-tool': 'wrong tool',
  'no-call': 'no tool call',
  error: 'not scored',
} as const;

function BenchReport({ report }: { report: ToolUseBenchReport }) {
  const s = report.summary;
  return (
    <div className="flex flex-col gap-2 text-sp-12" data-testid="tool-use-report">
      <p>
        <strong>{pct(s.accuracy)}</strong> picked the right tool ({s.correct} of {s.scored} scored
        {s.errors > 0 ? `, ${s.errors} not scored` : ''}). <strong>{pct(s.argValidity)}</strong> of
        calls had arguments that match the tool's input schema ({s.argsValid} of {s.argsChecked}).
        {s.noCall > 0 && ` ${s.noCall} answered without calling a tool.`}
      </p>
      <p className="text-sp-muted">
        Scoring used {s.promptTokens + s.completionTokens} tokens,{' '}
        {s.costUnknown
          ? 'cost not fully known for this model'
          : `about $${s.estimatedCostUSD.toFixed(4)}`}
      </p>
      {report.confusions.length > 0 && (
        <div>
          <p className="sp-label">Confused tools</p>
          <ul className="font-mono">
            {report.confusions.map((c) => (
              <li key={`${c.expected}\0${c.chosen}`}>
                {c.expected} → {c.chosen} ×{c.count}
              </li>
            ))}
          </ul>
        </div>
      )}
      <table className="w-full text-left">
        <thead>
          <tr className="text-sp-muted">
            <th className="font-normal">Request</th>
            <th className="font-normal">Expected</th>
            <th className="font-normal">Result</th>
          </tr>
        </thead>
        <tbody>
          {occurrenceKeys(report.results, (r) => `${r.tool}\0${r.request}`).map(([k, r]) => (
            <tr key={k} className="align-top">
              <td className="pr-2">{r.request}</td>
              <td className="pr-2 font-mono">{r.tool}</td>
              <td>
                {OUTCOME_LABEL[r.outcome]}
                {r.chosen && r.outcome === 'wrong-tool' && (
                  <span className="font-mono"> ({r.chosen})</span>
                )}
                {r.args === 'invalid' && (
                  <span className="block text-sp-muted">arguments: {r.argsIssue}</span>
                )}
                {r.args === 'not-json' && (
                  <span className="block text-sp-muted">arguments are not JSON</span>
                )}
                {r.error && <span className="block text-sp-muted">{r.error}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Score how well an AI Lab model picks and fills this server's tools. Nothing
 * runs on the server: the bench reads only the tool call the model asks for.
 */
export function McpToolUseBench({ tools, makeModel = desktopToolUseModel }: McpToolUseBenchProps) {
  const providers = useAiLabStore((s) => s.providers);
  const options = useMemo(() => buildModelOptions(providers), [providers]);
  const [key, setKey] = useState('');
  const [probes, setProbes] = useState<ToolUseProbe[]>([]);
  const [busy, setBusy] = useState<null | 'probes' | 'score'>(null);
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<ToolUseBenchReport | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // Closing the dialog must stop spending tokens.
  useEffect(() => () => abortRef.current?.abort(), []);
  // Probes and scores belong to one tool list: a different list starts over.
  const toolKey = tools.map((t) => t.name).join('\0');
  const [probesFor, setProbesFor] = useState(toolKey);
  if (probesFor !== toolKey) {
    setProbesFor(toolKey);
    setProbes([]);
    setReport(null);
    // A run for the old list must not land its probes or report on the new one.
    abortRef.current?.abort();
  }

  if (!hasCapability('aiLab.basic')) return null;

  const benched = tools.slice(0, MAX_AGENT_TOOLS_PER_CALL);
  const option = options.find((o) => o.key === key);

  const start = async (phase: 'probes' | 'score') => {
    if (!option) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(phase);
    setError(null);
    setReport(null);
    setProgress(null);
    const model = makeModel(option.cfg, option.model);
    try {
      if (phase === 'probes') {
        setProbes(await generateToolUseProbes(model, benched, { signal: controller.signal }));
      } else {
        setReport(
          await scoreToolUse(model, benched, probes, {
            signal: controller.signal,
            onProgress: (done, total) => setProgress([done, total]),
          })
        );
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : String(err));
    } finally {
      abortRef.current = null;
      setBusy(null);
    }
  };

  return (
    <section className="flex flex-col gap-2 border-t border-sp-line pt-3" aria-labelledby="tub">
      <div className="flex items-center gap-1">
        <h3 id="tub" className="text-sp-13 font-medium">
          Model tool-use score
        </h3>
        <HelpTip label="model tool-use score">
          A model writes one request per tool without naming it, then gets each request with all the
          tools attached. No tool runs. Only the model&rsquo;s choice and arguments are scored.
        </HelpTip>
      </div>
      {tools.length === 0 ? (
        <p className="text-sp-12 text-sp-muted">Connect to the server first.</p>
      ) : options.length === 0 ? (
        <p className="text-sp-12 text-sp-muted">Add a provider in AI Lab to score a model.</p>
      ) : (
        <>
          {tools.length > benched.length && (
            <p className="text-sp-12 text-sp-muted">
              Only the first {benched.length} of {tools.length} tools are scored, the most that one
              model call can carry.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Select value={key} onValueChange={setKey}>
              <SelectTrigger className="h-8 w-[260px] text-sp-12" aria-label="Model to score">
                <SelectValue placeholder="Choose a model" />
              </SelectTrigger>
              <SelectContent>
                {options.map((o) => (
                  <SelectItem key={o.key} value={o.key}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant="outline"
              size="sm"
              disabled={!option || busy !== null}
              loading={busy === 'probes'}
              onClick={() => void start('probes')}
            >
              Write requests
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!option || busy !== null || probes.length === 0}
              loading={busy === 'score'}
              onClick={() => void start('score')}
            >
              {probes.length > 0
                ? `Score ${probes.length} request${probes.length === 1 ? '' : 's'}`
                : 'Score requests'}
            </Button>
            {busy && (
              <Button variant="ghost" size="sm" onClick={() => abortRef.current?.abort()}>
                Cancel
              </Button>
            )}
            {progress && busy === 'score' && (
              <span className="text-sp-12 text-sp-muted">
                {progress[0]} of {progress[1]}
              </span>
            )}
          </div>
          {probes.length > 0 && (
            <ul className="flex flex-col gap-1 text-sp-12" aria-label="Requests to score">
              {occurrenceKeys(probes, (p) => `${p.tool}\0${p.request}`).map(([k, p, i]) => (
                <li key={k} className="flex items-start gap-2">
                  <span className="font-mono text-sp-muted">{p.tool}</span>
                  <span className="flex-1">{p.request}</span>
                  <button
                    type="button"
                    aria-label={`Remove request ${i + 1}`}
                    disabled={busy !== null}
                    onClick={() => setProbes((prev) => prev.filter((_, j) => j !== i))}
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {error && (
        <div role="alert" className="text-sp-12 text-danger">
          {error}
        </div>
      )}
      {report && <BenchReport report={report} />}
    </section>
  );
}
