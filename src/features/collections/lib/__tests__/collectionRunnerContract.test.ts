import {
  CONTRACT_FIXTURE_CONFORMING,
  CONTRACT_FIXTURE_SPEC,
  CONTRACT_FIXTURE_VIOLATING,
  CONTRACT_FIXTURE_VIOLATION_PATHS,
} from '@shared/contracts/fixtures';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearContractCache } from '@/features/contracts/lib/contractCheck';
import { useCollectionStore } from '@/store/useCollectionStore';
import type { Response as ApiResponse, Collection, HttpRequest } from '@/types';
import type { RunnableRequest } from '../flattenRunnables';

// The app runner's contract check, against the same fixture the CLI test uses
// (cli/src/runner/__tests__/contract.test.ts): both must report the same paths.

const replies: Array<
  typeof CONTRACT_FIXTURE_VIOLATING | typeof CONTRACT_FIXTURE_CONFORMING | { status: 0 }
> = [];
let callIndex = 0;

const runRequestMock = vi.fn(async (): Promise<ApiResponse> => {
  const reply = replies[callIndex++] ?? CONTRACT_FIXTURE_CONFORMING;
  return {
    id: 'r',
    requestId: 'req',
    status: reply.status,
    statusText: 'OK',
    headers: 'headers' in reply ? reply.headers : {},
    body: 'body' in reply ? reply.body : '',
    size: 0,
    time: 1,
    timestamp: Date.now(),
  };
});

vi.mock('@/features/registry/registry', () => ({
  protocolRegistry: {
    get: (id: string) =>
      id === 'http'
        ? { id: 'http', runRequest: runRequestMock, injectVariables: (r: unknown) => r }
        : undefined,
  },
}));

import { runCollection } from '../collectionRunner';

function runnable(id: string, name: string, extra: Partial<HttpRequest> = {}): RunnableRequest {
  return {
    itemId: id,
    name,
    request: {
      id,
      name,
      type: 'http',
      method: 'GET',
      url: 'https://api.example.com/users/42',
      headers: [],
      params: [],
      body: { type: 'none' },
      auth: { type: 'none' },
      ...extra,
    },
  };
}

function run(collection: Collection, runnables: RunnableRequest[]) {
  useCollectionStore.setState({ collections: [collection], activeCollectionId: null });
  return runCollection(
    {
      collection,
      scopeName: collection.name,
      runnables,
      baseVars: {},
      iterations: 1,
      dataRows: [],
      delayMs: 0,
      stopOnFailure: false,
    },
    () => {},
    new AbortController().signal
  );
}

const withSpec: Collection = {
  id: 'c',
  name: 'C',
  items: [],
  contractSpec: { source: 'inline', inline: CONTRACT_FIXTURE_SPEC },
};

beforeEach(() => {
  replies.length = 0;
  callIndex = 0;
  runRequestMock.mockClear();
  clearContractCache();
});

describe('runCollection — contract validation', () => {
  it('fails a violating response with the shared fixture paths and passes a conforming one', async () => {
    replies.push(CONTRACT_FIXTURE_VIOLATING, CONTRACT_FIXTURE_CONFORMING);
    const result = await run(withSpec, [runnable('1', 'bad'), runnable('2', 'good')]);

    const [bad, good] = result.requests;
    expect(bad?.status).toBe('failed');
    expect(bad?.contract?.violations.map((v) => v.path).sort()).toEqual(
      CONTRACT_FIXTURE_VIOLATION_PATHS
    );
    expect(bad?.assertions.some((a) => a.name === 'Contract: getUser' && !a.passed)).toBe(true);
    expect(good?.status).toBe('success');
    expect(good?.contract).toMatchObject({ status: 'pass' });
    expect(result.summary).toMatchObject({ passed: 1, failed: 1 });
  });

  it('validates against the operation a contractRef pins', async () => {
    replies.push(CONTRACT_FIXTURE_VIOLATING);
    const result = await run(withSpec, [
      runnable('1', 'pinned', {
        url: 'https://api.example.com/unrelated',
        contractRef: { operationId: 'getUser' },
      }),
    ]);
    expect(result.requests[0]?.contract?.status).toBe('fail');
  });

  it('adds nothing without an attached spec, and a skipped check never fails', async () => {
    replies.push(CONTRACT_FIXTURE_VIOLATING);
    const plain = await run({ id: 'c', name: 'C', items: [] }, [runnable('1', 'x')]);
    expect(plain.requests[0]).toMatchObject({ status: 'success' });
    expect(plain.requests[0]?.contract).toBeUndefined();

    replies.length = 0;
    callIndex = 0;
    replies.push(CONTRACT_FIXTURE_VIOLATING);
    const unmatched = await run(withSpec, [
      runnable('1', 'x', { url: 'https://api.example.com/health' }),
    ]);
    expect(unmatched.requests[0]).toMatchObject({ status: 'success' });
    expect(unmatched.requests[0]?.contract?.status).toBe('skipped');
  });

  it('never lets a passing contract rescue a failed status', async () => {
    replies.push({ ...CONTRACT_FIXTURE_CONFORMING, status: 500 });
    const result = await run(withSpec, [runnable('1', 'x')]);
    expect(result.requests[0]?.status).toBe('failed');
  });
});
