import type { Trace, TraceEvent } from './types';

/**
 * The only agent-run data eligible for external telemetry. This intentionally
 * omits all content, credentials, URLs, request arguments, and error text.
 */
export interface TelemetryTrace {
  id: string;
  suiteId: string;
  taskId: string;
  trial: number;
  agentId: string;
  startedAt: number;
  finishedAt?: number;
  events: TelemetryTraceEvent[];
}

export type TelemetryTraceEvent =
  | {
      id: string;
      type: 'model.completed';
      timestamp: number;
      providerId: string;
      model: string;
      durationMs: number;
      usage?: { inputTokens: number; outputTokens: number };
      costUSD?: number;
    }
  | {
      id: string;
      type: 'model.failed';
      timestamp: number;
      providerId: string;
      model: string;
      durationMs: number;
    }
  | {
      id: string;
      type: 'tool.completed' | 'tool.failed';
      timestamp: number;
      toolName: string;
      durationMs: number;
    }
  | { id: string; type: 'run.completed'; timestamp: number; status: string };

function projectEvent(event: TraceEvent): TelemetryTraceEvent | undefined {
  switch (event.type) {
    case 'model.completed':
      return {
        id: event.id,
        type: event.type,
        timestamp: event.timestamp,
        providerId: event.providerId,
        model: event.model,
        durationMs: event.durationMs,
        ...(event.usage ? { usage: event.usage } : {}),
        ...(event.costUSD === undefined ? {} : { costUSD: event.costUSD }),
      };
    case 'model.failed':
      return {
        id: event.id,
        type: event.type,
        timestamp: event.timestamp,
        providerId: event.providerId,
        model: event.model,
        durationMs: event.durationMs,
      };
    case 'tool.completed':
    case 'tool.failed':
      return {
        id: event.id,
        type: event.type,
        timestamp: event.timestamp,
        toolName: event.toolName,
        durationMs: event.durationMs,
      };
    case 'run.completed':
      return { id: event.id, type: event.type, timestamp: event.timestamp, status: event.status };
    default:
      return undefined;
  }
}

/** Projects a raw agent trace to the strict metadata-only telemetry contract. */
export function projectTraceForTelemetry(trace: Trace): TelemetryTrace {
  return {
    id: trace.id,
    suiteId: trace.suiteId,
    taskId: trace.taskId,
    trial: trace.trial,
    agentId: trace.agentId,
    startedAt: trace.startedAt,
    ...(trace.finishedAt === undefined ? {} : { finishedAt: trace.finishedAt }),
    events: trace.events
      .map(projectEvent)
      .filter((event): event is TelemetryTraceEvent => event !== undefined),
  };
}
