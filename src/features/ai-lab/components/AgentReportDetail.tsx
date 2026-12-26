import { type AgentSuiteReport, serializeContentBlocks } from '@shared/agent-lab';
import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { agentTrialRegressionCase, REGRESSION_DATASET_NAME } from '../lib/regressionCase';
import { formatReliability } from '../lib/reliabilityFormat';
import type { AiLabReportEnvelope } from '../run-engine/reportEnvelope';
import type { DatasetCase } from '../types';
import { ShowMore, useShowMore } from './ShowMore';
import { StatusChip } from './StatusChip';
import { VerdictChip } from './VerdictChip';

type AgentReport = Extract<AiLabReportEnvelope, { kind: 'agent-suite' }>;
type Trial = AgentSuiteReport['results'][number];

/** Tokens and cost of the agent and its judges, and how many calls reported them. */
function resourceUsage(results: Trial[]) {
  const total = {
    inputTokens: 0,
    outputTokens: 0,
    costUSD: 0,
    calls: 0,
    usageKnown: 0,
    costKnown: 0,
  };
  for (const result of results) {
    for (const event of result.trace.events) {
      if (event.type === 'model.failed') {
        total.calls += 1;
      } else if (event.type === 'model.completed') {
        total.calls += 1;
        if (event.usage) {
          total.usageKnown += 1;
          total.inputTokens += event.usage.inputTokens;
          total.outputTokens += event.usage.outputTokens;
        }
        if (event.costUSD !== undefined) {
          total.costKnown += 1;
          total.costUSD += event.costUSD;
        }
      }
    }
    for (const score of result.scores) {
      if (score.kind === 'judge') {
        total.calls += score.resourceCalls?.attempted ?? 1;
        total.usageKnown += score.resourceCalls?.usageKnown ?? (score.usage ? 1 : 0);
        total.costKnown += score.resourceCalls?.costKnown ?? (score.costUSD !== undefined ? 1 : 0);
      }
      if (score.usage) {
        total.inputTokens += score.usage.inputTokens;
        total.outputTokens += score.usage.outputTokens;
      }
      if (score.costUSD !== undefined) total.costUSD += score.costUSD;
    }
  }
  return total;
}

const percent = (rate: number) => `${Number((rate * 100).toFixed(1))}%`;
const range = ({ low, high }: { low: number; high: number }) =>
  `95% range ${percent(low)}–${percent(high)}`;

export function AgentReportDetail({
  report,
  actions,
  onSaveRegression,
}: {
  report: AgentReport;
  actions: ReactNode;
  onSaveRegression: (source: DatasetCase) => void;
}) {
  const { results, summary } = report.payload;
  const taskById = new Map(report.suite.tasks.map((task) => [task.id, task]));
  const severalAgents = report.suite.agents.length > 1;
  const usage = resourceUsage(results);
  /** A total that leaves calls out must not read as the whole. */
  const partly = (known: number) => (known < usage.calls ? ' (partly known)' : '');
  const exceptions = [
    [summary.failed, 'failed'],
    [summary.errors, summary.errors === 1 ? 'error' : 'errors'],
    [summary.cancelled, 'stopped'],
  ] as const;

  // Failures first, so the cap never hides one behind trials that passed.
  const trials = useShowMore(
    [...results].sort((a, b) => Number(a.status === 'passed') - Number(b.status === 'passed')),
    10
  );
  const tasks = useShowMore(summary.reliabilityByCase, 20);

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="truncate text-sp-14 font-semibold text-sp-text">{report.name}</h2>
          <p className="mt-2 text-sp-22 font-semibold tabular-nums text-sp-text">
            {percent(summary.passRate)} passed
          </p>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sp-12 text-sp-muted tabular-nums">
            <span>
              {summary.passed} of {summary.total} trials
            </span>
            {exceptions.map(([count, label]) =>
              count > 0 ? (
                <span key={label} className={label === 'stopped' ? undefined : 'text-destructive'}>
                  {count} {label}
                </span>
              ) : null
            )}
            <span>{range(summary.confidence95)}</span>
            <span>
              {usage.costKnown
                ? `$${usage.costUSD.toFixed(6)}${partly(usage.costKnown)}`
                : 'Cost unknown'}
            </span>
            <span>
              {usage.usageKnown
                ? `${usage.inputTokens} tokens in, ${usage.outputTokens} out${partly(usage.usageKnown)}`
                : 'Tokens unknown'}
            </span>
          </div>
        </div>
        {actions}
      </div>

      <section className="space-y-1">
        <h3 className="sp-label">Tasks</h3>
        {tasks.shown.map((task) => {
          const source = taskById.get(task.taskId);
          return (
            <details key={`${task.agentId}:${task.taskId}`} className="group">
              <summary className="flex cursor-pointer list-none items-center gap-2 rounded-sp-btn px-2 py-1.5 text-sp-12 hover:bg-sp-hover">
                <ChevronRight
                  className="size-3.5 shrink-0 text-sp-muted group-open:rotate-90"
                  aria-hidden
                />
                <span className="min-w-0 truncate text-sp-text">{task.taskId}</span>
                {severalAgents && <span className="shrink-0 text-sp-muted">{task.agentId}</span>}
                <span className="ml-auto shrink-0 text-sp-text tabular-nums">
                  {task.passed} of {task.total} passed
                </span>
                <span className="shrink-0 text-sp-muted tabular-nums">
                  {range(task.confidence95)}
                </span>
              </summary>
              <div className="space-y-3 px-2 pt-1 pb-3 pl-7.5 text-sp-12">
                {formatReliability(task.passAtK, task.passToK).map((line) => (
                  <p key={line} className="text-sp-muted">
                    {line}
                  </p>
                ))}
                <TextBlock label="Input">
                  {source
                    ? serializeContentBlocks(source.input)
                    : 'This task is not in the report.'}
                </TextBlock>
                {source?.reference && (
                  <TextBlock label="Reference">
                    {serializeContentBlocks(source.reference)}
                  </TextBlock>
                )}
              </div>
            </details>
          );
        })}
        <ShowMore hidden={tasks.hidden} onClick={tasks.showMore} />
      </section>

      <section className="space-y-3">
        <h3 className="sp-label">Trials</h3>
        {trials.shown.map((trial) => {
          const task = taskById.get(trial.taskId);
          const failed = trial.status === 'failed' || trial.status === 'error';
          return (
            <article
              key={`${trial.agentId}:${trial.taskId}:${trial.trial}`}
              className="space-y-3 rounded-sp-card bg-sp-surface-lo p-3 text-sp-12"
            >
              <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-medium text-sp-text">{trial.taskId}</span>
                <span className="text-sp-muted">Trial {trial.trial}</span>
                {severalAgents && <span className="text-sp-muted">{trial.agentId}</span>}
                <StatusChip state={trial.status} />
                {failed && task && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="ml-auto"
                    title={`Adds this task to the ${REGRESSION_DATASET_NAME} dataset`}
                    onClick={() => onSaveRegression(agentTrialRegressionCase(trial, task))}
                  >
                    Save as regression case
                  </Button>
                )}
              </div>
              {trial.error && <p className="text-destructive">{trial.error}</p>}
              <pre className="max-h-32 overflow-auto whitespace-pre-wrap font-sans text-sp-text">
                {serializeContentBlocks(trial.output) || (
                  <span className="text-sp-muted">No output</span>
                )}
              </pre>
              {trial.scores.map((score) => (
                <TrialScore key={score.graderId} score={score} />
              ))}
              <details>
                <summary className="cursor-pointer text-sp-muted">Events</summary>
                <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap font-mono text-sp-11 text-sp-text">
                  {trial.trace.events.map((event) => JSON.stringify(event)).join('\n')}
                </pre>
              </details>
            </article>
          );
        })}
        <ShowMore hidden={trials.hidden} onClick={trials.showMore} />
      </section>
    </div>
  );
}

function TextBlock({ label, children }: { label: string; children: string }) {
  return (
    <div>
      <span className="sp-label">{label}</span>
      <pre className="mt-1 whitespace-pre-wrap font-sans text-sp-text">{children}</pre>
    </div>
  );
}

/** One grader's verdict, with what each judge said. */
function TrialScore({ score }: { score: Trial['scores'][number] }) {
  return (
    <div className="space-y-1 text-sp-muted">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-sp-text">{score.graderId}</span>
        <VerdictChip passed={score.passed} />
        {score.score !== undefined && (
          <span className="tabular-nums">{score.score.toFixed(2)}</span>
        )}
        {score.detail && <span>{score.detail}</span>}
      </div>
      {score.judgeVotes?.map((vote) => (
        <p key={`${vote.providerId}:${vote.model}`}>
          {vote.model}: {vote.label} ({vote.score.toFixed(2)}).{' '}
          {vote.reasoning && <span>{vote.reasoning}</span>}
        </p>
      ))}
      {score.judgeFailures?.map((failure) => (
        <p key={`${failure.providerId}:${failure.model}`} className="text-destructive">
          {failure.model}: {failure.error}
        </p>
      ))}
    </div>
  );
}
