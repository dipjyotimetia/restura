/** Synthetic evidence only. This module never reads the live stream timeline. */
export const JOURNEY_SOURCES = ['http', 'kafka', 'sse'] as const;
export type JourneySource = (typeof JOURNEY_SOURCES)[number];

const MAX_OBSERVATIONS = 1_000;

export interface JourneyObservation {
  /** Stable, non-sensitive per-source offset, not a clock or causal claim. */
  readonly offset: number;
  readonly correlation: string | null;
}

export interface JourneyWindow {
  readonly complete: boolean;
  readonly observations: readonly JourneyObservation[];
}

export interface OfflineJourney {
  readonly correlation: string;
  readonly windows: Readonly<Record<JourneySource, JourneyWindow>>;
}

export type JourneyVerdict =
  | { readonly status: 'passed' }
  | { readonly status: 'failed'; readonly sources: readonly JourneySource[] }
  | { readonly status: 'not_verified'; readonly sources: readonly JourneySource[] };

const SYNTHETIC_ID = /^demo-[a-z0-9-]{1,59}$/;
type JsonObject = Record<string, unknown>;

function objectWithKeys(value: unknown, keys: readonly string[]): value is JsonObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function parseWindow(value: unknown): JourneyWindow | undefined {
  if (!objectWithKeys(value, ['complete', 'observations'])) return undefined;
  if (typeof value.complete !== 'boolean' || !Array.isArray(value.observations)) return undefined;
  if (value.observations.length > MAX_OBSERVATIONS) return undefined;
  const offsets = new Set<number>();
  const observations: JourneyObservation[] = [];
  for (const obs of value.observations) {
    if (!objectWithKeys(obs, ['offset', 'correlation'])) return undefined;
    const { offset, correlation } = obs;
    if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) return undefined;
    if (
      correlation !== null &&
      (typeof correlation !== 'string' || !SYNTHETIC_ID.test(correlation))
    ) {
      return undefined;
    }
    if (offsets.has(offset)) return undefined;
    offsets.add(offset);
    observations.push({ offset, correlation });
  }
  observations.sort((a, b) => a.offset - b.offset);
  return { complete: value.complete, observations };
}

export function parseJourney(value: unknown): OfflineJourney | undefined {
  if (!objectWithKeys(value, ['correlation', 'windows'])) return undefined;
  if (typeof value.correlation !== 'string' || !SYNTHETIC_ID.test(value.correlation)) {
    return undefined;
  }
  if (!objectWithKeys(value.windows, JOURNEY_SOURCES)) return undefined;
  const http = parseWindow(value.windows.http);
  const kafka = parseWindow(value.windows.kafka);
  const sse = parseWindow(value.windows.sse);
  if (!http || !kafka || !sse) return undefined;
  return { correlation: value.correlation, windows: { http, kafka, sse } };
}

/** Exactly one observation per source with the selected ID, within complete windows. */
export function evaluateJourney(value: unknown): JourneyVerdict {
  const journey = parseJourney(value);
  if (!journey) return { status: 'not_verified', sources: JOURNEY_SOURCES };
  const unknown = JOURNEY_SOURCES.filter((source) => {
    const window = journey.windows[source];
    return !window.complete || window.observations.some((obs) => obs.correlation === null);
  });
  if (unknown.length > 0) return { status: 'not_verified', sources: unknown };

  const failed = JOURNEY_SOURCES.filter((source) => {
    const observations = journey.windows[source].observations;
    return observations.filter((obs) => obs.correlation === journey.correlation).length !== 1;
  });
  if (failed.length > 0) return { status: 'failed', sources: failed };
  return { status: 'passed' };
}

export interface JourneyCase {
  readonly caseId: string;
  readonly revision: number;
  readonly observationDigest: string;
  readonly observation: OfflineJourney;
}

export function parseJourneyCase(value: unknown): JourneyCase | undefined {
  if (
    !objectWithKeys(value, [
      'schemaVersion',
      'kind',
      'caseId',
      'revision',
      'observationDigest',
      'observation',
    ])
  ) {
    return undefined;
  }
  const { caseId, revision, observationDigest } = value;
  if (
    value.schemaVersion !== 1 ||
    value.kind !== 'journey' ||
    typeof caseId !== 'string' ||
    !SYNTHETIC_ID.test(caseId) ||
    typeof revision !== 'number' ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    typeof observationDigest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(observationDigest)
  ) {
    return undefined;
  }
  const observation = parseJourney(value.observation);
  return observation ? { caseId, revision, observationDigest, observation } : undefined;
}

/** Encode the parsed observation in fixed source, offset and field order. */
export function canonicalJourneyObservation(observation: OfflineJourney): string {
  return JSON.stringify({
    correlation: observation.correlation,
    windows: Object.fromEntries(
      JOURNEY_SOURCES.map((source) => {
        const window = observation.windows[source];
        return [
          source,
          {
            complete: window.complete,
            observations: [...window.observations]
              .sort((a, b) => a.offset - b.offset)
              .map(({ offset, correlation }) => ({ offset, correlation })),
          },
        ];
      })
    ),
  });
}
