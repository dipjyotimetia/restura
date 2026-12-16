import { describe, expect, it } from 'vitest';
import { type AiLabReportEnvelope, AiLabReportEnvelopeSchema } from '../reportEnvelope';
import {
  AgentReportTooLargeError,
  ReportNotRetainedError,
  retainAgentReports,
  retainSavedReport,
  sanitizeAgentSuiteReportForPersistence,
  sanitizeArenaReportForPersistence,
} from '../reportSanitizer';

function agentEnvelope(text: string): Extract<AiLabReportEnvelope, { kind: 'agent-suite' }> {
  return {
    id: 'report',
    kind: 'agent-suite',
    name: 'suite',
    startedAt: 1,
    finishedAt: 2,
    status: 'passed',
    suite: {
      schemaVersion: 2,
      id: 'suite',
      name: 'suite',
      mode: 'regression',
      agents: [
        {
          id: 'agent',
          model: { providerId: 'p', model: 'm' },
          instructions: text,
          tools: [],
          limits: { maxSteps: 1, maxWallTimeMs: 1000 },
        },
      ],
      tasks: [{ id: 'task', input: [{ type: 'text', text }] }],
      graders: [],
      trials: 1,
    },
    payload: {
      suiteId: 'suite',
      status: 'passed',
      results: [],
      summary: {
        total: 0,
        passed: 0,
        failed: 0,
        errors: 0,
        cancelled: 0,
        passRate: 0,
        confidence95: { low: 0, high: 0 },
        passAtK: {},
        passToK: {},
        reliabilityByCase: [],
      },
    },
  };
}

function evalEnvelope(
  id: string,
  startedAt: number,
  output = 'ok'
): Extract<AiLabReportEnvelope, { kind: 'eval' }> {
  return {
    id,
    kind: 'eval',
    name: id,
    startedAt,
    finishedAt: startedAt + 1,
    status: 'passed',
    payload: {
      id,
      evalConfigId: 'cfg',
      configName: id,
      startedAt,
      status: 'done',
      totalCells: 1,
      cells: [
        {
          caseId: 'c',
          modelRef: { providerConfigId: 'p', model: 'm' },
          output,
          ok: true,
          latencyMs: 1,
          cost: 0,
          scores: [],
          passed: true,
        },
      ],
    },
  };
}

describe('agent report persistence sanitization', () => {
  it('redacts recursive secrets, credential headers, query values, and token-shaped bodies', () => {
    const envelope = agentEnvelope('Bearer sk-supersecret https://x.test/a?token=secret');
    (envelope.payload as unknown as { debug: unknown }).debug = {
      authorization: 'Bearer raw',
      headers: { Authorization: 'Bearer raw', Accept: 'json' },
      password: 'raw',
    };
    const serialized = JSON.stringify(sanitizeAgentSuiteReportForPersistence(envelope));
    expect(serialized).not.toContain('supersecret');
    expect(serialized).not.toContain('Bearer raw');
    expect(serialized).not.toContain('"password":"raw"');
    expect(serialized).toContain('[REDACTED]');
  });

  it('removes arbitrary URL credentials and fragments', () => {
    const envelope = agentEnvelope(
      'https://arbitrary-user:arbitrary-password@example.test/path?safe=value#private-fragment'
    );

    const serialized = JSON.stringify(sanitizeAgentSuiteReportForPersistence(envelope));

    expect(serialized).not.toContain('arbitrary-user');
    expect(serialized).not.toContain('arbitrary-password');
    expect(serialized).not.toContain('private-fragment');
    expect(serialized).not.toContain('value');
    expect(serialized).toContain('https://example.test/path');
  });

  it('redacts uppercase HTTP URLs and every URI-backed content block without leaking opaque payloads', () => {
    const envelope = agentEnvelope(
      'HTTPS://upper-user:upper-password@example.test/path?apiKey=upper-secret#upper-fragment'
    );
    envelope.suite.tasks[0]!.input = [
      {
        type: 'image',
        mimeType: 'image/png',
        uri: 'HTTP://media-user:media-password@example.test/image?sig=media-secret#media-fragment',
      },
      {
        type: 'audio',
        mimeType: 'audio/wav',
        uri: 'data:audio/wav;base64,opaque-audio-secret',
      },
      {
        type: 'document',
        mimeType: 'application/pdf',
        uri: 'blob:https://example.test/opaque-blob-secret',
      },
    ];
    envelope.payload.results = [
      {
        taskId: 'task',
        agentId: 'agent',
        trial: 1,
        status: 'passed',
        output: [
          {
            type: 'document',
            mimeType: 'application/pdf',
            uri: 'vault:opaque-document-secret',
          },
        ],
        trace: {
          id: 'trace',
          suiteId: 'suite',
          taskId: 'task',
          trial: 1,
          agentId: 'agent',
          startedAt: 1,
          events: [],
        },
        scores: [],
      },
    ];

    const serialized = JSON.stringify(sanitizeAgentSuiteReportForPersistence(envelope));

    for (const secret of [
      'upper-user',
      'upper-password',
      'upper-secret',
      'upper-fragment',
      'media-user',
      'media-password',
      'media-secret',
      'media-fragment',
      'opaque-audio-secret',
      'opaque-blob-secret',
      'opaque-document-secret',
    ]) {
      expect(serialized).not.toContain(secret);
    }
    expect(serialized).toContain('https://example.test/path');
    expect(serialized).toContain('data:audio/wav;base64,[REDACTED]');
    expect(serialized).toContain('[REDACTED BLOB URI]');
    expect(serialized).toContain('vault:[REDACTED]');
  });

  it.each([
    ['leading spaces', '   data:text/plain,space-prefixed-secret', 'data:text/plain,[REDACTED]'],
    ['leading tab', '\tblob:https://example.test/tab-prefixed-secret', '[REDACTED BLOB URI]'],
    [
      'leading Unicode whitespace',
      '\u00a0data:text/plain,unicode-prefixed-secret',
      'data:text/plain,[REDACTED]',
    ],
    [
      'malformed data URI',
      ' data:text/malformed-secret-without-comma',
      'data:[REDACTED INVALID URI]',
    ],
    [
      'leading newline',
      '\nHTTP://user:password@example.test/path?token=newline-secret',
      'http://example.test/path',
    ],
    ['leading controls', '\u0000\u001fvault:control-prefixed-secret', 'vault:[REDACTED]'],
    [
      'leading zero-width format control',
      '\u200bdata:text/plain,format-prefixed-secret',
      'data:text/plain,[REDACTED]',
    ],
    [
      'leading word-joiner format control',
      '\u2060blob:https://example.test/format-prefixed-secret',
      '[REDACTED BLOB URI]',
    ],
    [
      'leading bidi controls',
      '\u202e\u2066HTTP://user:password@example.test/path?token=bidi-prefixed-secret',
      'http://example.test/path',
    ],
    ['leading bidi mark on opaque URI', '\u200fvault:opaque-prefixed-secret', 'vault:[REDACTED]'],
  ])(
    'classifies %s before URI redaction and keeps the report schema-valid',
    (_label, uri, marker) => {
      const envelope = agentEnvelope('safe');
      envelope.suite.tasks[0]!.input = [{ type: 'document', mimeType: 'text/plain', uri }];

      const sanitized = sanitizeAgentSuiteReportForPersistence(envelope);
      const serialized = JSON.stringify(sanitized);

      expect(serialized).not.toContain('prefixed-secret');
      expect(serialized).not.toContain('newline-secret');
      expect(serialized).not.toContain('malformed-secret');
      expect(serialized).toContain(marker);
      expect(AiLabReportEnvelopeSchema.safeParse(sanitized).success).toBe(true);
    }
  );

  it('preserves resource token counters and round-trips through the report schema', () => {
    const envelope = agentEnvelope('safe');
    envelope.payload.execution = {
      modelCapabilities: [
        {
          providerId: 'p',
          model: 'm',
          capabilities: {
            inputModalities: ['text'],
            outputModalities: ['text'],
            structuredOutput: false,
            toolCalling: true,
            parallelToolCalls: false,
            reasoning: false,
            continuation: false,
            serverTools: [],
          },
          assertedByUser: true,
          provenance: { source: 'user-override' },
        },
      ],
    };
    envelope.payload.results = [
      {
        taskId: 'task',
        agentId: 'agent',
        trial: 1,
        status: 'passed',
        output: [],
        trace: {
          id: 'trace',
          suiteId: 'suite',
          taskId: 'task',
          trial: 1,
          agentId: 'agent',
          startedAt: 1,
          events: [],
        },
        scores: [
          {
            graderId: 'judge',
            kind: 'judge',
            passed: true,
            usage: { inputTokens: 12, outputTokens: 4 },
            resourceCalls: { attempted: 3, usageKnown: 2, costKnown: 1 },
          },
        ],
      },
    ];
    envelope.suite.agents[0]!.limits.maxTokens = 123;

    const sanitized = sanitizeAgentSuiteReportForPersistence(envelope);

    expect(sanitized.payload.results[0]!.scores[0]!.usage).toEqual({
      inputTokens: 12,
      outputTokens: 4,
    });
    expect(sanitized.suite.agents[0]!.limits.maxTokens).toBe(123);
    expect(sanitized.payload.execution).toEqual(envelope.payload.execution);
    expect(AiLabReportEnvelopeSchema.parse(sanitized)).toEqual(sanitized);
  });

  it('rejects unvalidated capability provenance fields that could carry secrets', () => {
    const envelope = agentEnvelope('safe') as unknown as Record<string, unknown>;
    const payload = envelope.payload as Record<string, unknown>;
    payload.execution = {
      modelCapabilities: [
        {
          providerId: 'p',
          model: 'm',
          capabilities: {
            inputModalities: ['text'],
            outputModalities: ['text'],
            structuredOutput: false,
            toolCalling: false,
            parallelToolCalls: false,
            reasoning: false,
            continuation: false,
            serverTools: [],
          },
          assertedByUser: true,
          provenance: { source: 'user-override', token: 'must-not-round-trip' },
        },
      ],
    };

    const parsed = AiLabReportEnvelopeSchema.parse(envelope);

    expect(JSON.stringify(parsed)).not.toContain('must-not-round-trip');
  });

  it('truncates large content with an explicit marker and refuses an irreducibly oversized report', () => {
    const sanitized = sanitizeAgentSuiteReportForPersistence(agentEnvelope('x'.repeat(100_000)));
    expect(JSON.stringify(sanitized)).toContain('[TRUNCATED');

    const impossible = agentEnvelope('small');
    impossible.payload.summary.passAtK = Object.fromEntries(
      Array.from({ length: 180_000 }, (_, index) => [index, index])
    );
    expect(() => sanitizeAgentSuiteReportForPersistence(impossible)).toThrow(
      AgentReportTooLargeError
    );
  });

  it('retains at most 20 reports and evicts oldest deterministically', () => {
    const reports = Object.fromEntries(
      Array.from({ length: 25 }, (_, index) => {
        const report = agentEnvelope('safe');
        report.id = `r-${String(index).padStart(2, '0')}`;
        report.startedAt = index;
        return [report.id, report];
      })
    );
    const retained = retainAgentReports(reports);
    expect(Object.keys(retained)).toHaveLength(20);
    expect(retained['r-24']).toBeDefined();
    expect(retained['r-00']).toBeUndefined();
  });

  it('caps eval reports at the newest 50 without touching agent reports', () => {
    const reports: Record<string, AiLabReportEnvelope> = {};
    for (let index = 0; index < 60; index++) {
      const id = `e-${String(index).padStart(2, '0')}`;
      reports[id] = evalEnvelope(id, index);
    }
    const agent = agentEnvelope('safe');
    reports[agent.id] = agent;
    const retained = retainAgentReports(reports);
    expect(Object.keys(retained).filter((id) => id.startsWith('e-'))).toHaveLength(50);
    expect(retained['e-59']).toBeDefined();
    expect(retained['e-10']).toBeDefined();
    expect(retained['e-09']).toBeUndefined();
    expect(retained[agent.id]).toBeDefined();
  });

  it('enforces the eval byte budget, keeping the newest reports that fit', () => {
    const reports = Object.fromEntries(
      [0, 1, 2, 3].map((index) => [
        `e-${index}`,
        evalEnvelope(`e-${index}`, index, 'x'.repeat(1000)),
      ])
    );
    const one = new TextEncoder().encode(JSON.stringify(reports['e-0'])).byteLength;
    const retained = retainAgentReports(reports, { evalBytes: one * 2 + 1 });
    expect(Object.keys(retained).sort()).toEqual(['e-2', 'e-3']);
  });
});

describe('arena report retention (#1046)', () => {
  it('caps arena reports at the newest 30 and redacts URLs in match errors', () => {
    const reports: Record<string, AiLabReportEnvelope> = {};
    for (let index = 0; index < 35; index++) {
      const id = `a-${String(index).padStart(2, '0')}`;
      reports[id] = {
        id,
        kind: 'arena',
        name: 'Arena',
        startedAt: index,
        finishedAt: index,
        status: 'passed',
        payload: {
          id,
          datasetId: 'ds',
          datasetName: 'Dataset',
          modelKeys: [],
          modelLabels: {},
          matches: [],
          startedAt: index,
          status: 'done',
        },
      };
    }
    const retained = retainAgentReports(reports);
    expect(Object.keys(retained)).toHaveLength(30);
    expect(retained['a-34']).toBeDefined();
    expect(retained['a-04']).toBeUndefined();

    const sanitized = sanitizeArenaReportForPersistence({
      ...(reports['a-34'] as Extract<AiLabReportEnvelope, { kind: 'arena' }>),
      payload: {
        ...(reports['a-34'] as Extract<AiLabReportEnvelope, { kind: 'arena' }>).payload,
        matches: [
          {
            a: 'x',
            b: 'y',
            winner: 'error',
            error: 'GET https://api.example.com/v1?key=sk-secret',
          },
        ],
      },
    });
    expect(sanitized.payload.matches[0]?.error).not.toContain('sk-secret');
  });
});

describe('retainSavedReport', () => {
  it('fails when the newest report alone exceeds its byte budget instead of dropping it silently', () => {
    const existing = { small: evalEnvelope('small', 1) };
    expect(() =>
      retainSavedReport(existing, evalEnvelope('big', 2, 'x'.repeat(3_000)), { evalBytes: 2_000 })
    ).toThrow(ReportNotRetainedError);
  });

  it('stores a compacted, redacted eval report when it fits', () => {
    const output = `{"access_token":"retained-access-token-123456"}${'y'.repeat(20_000)}`;
    const reports = retainSavedReport({}, evalEnvelope('e', 1, output));
    const stored = JSON.stringify(reports.e);
    expect(stored).not.toContain('retained-access-token-123456');
    expect(stored.length).toBeLessThan(10_000);
  });
});
