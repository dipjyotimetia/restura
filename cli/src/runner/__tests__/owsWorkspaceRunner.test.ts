import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OwsBindings, OwsLayout } from '@shared/ows/bindings';
import { saveOwsWorkflowArtifact } from '@shared/ows/node/workspace';
import type { Fetcher } from '@shared/protocol/types';
import type { HttpRequest } from '@shared/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LoadedCollection, LoadedRequest } from '../collectionLoader';
import { executeHttp } from '../executors/http';
import { runOwsWorkspaceWorkflow, toOwsResourceId } from '../owsWorkspaceRunner';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const request: LoadedRequest = {
  relativePath: 'get-billing.yaml',
  folderPath: [],
  type: 'http',
  request: {
    id: 'request-1',
    name: 'Get billing',
    type: 'http',
    method: 'GET',
    url: 'https://example.test/billing',
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
  },
};

const loadedCollection: LoadedCollection = {
  meta: { name: 'OWS CLI' },
  requests: [request],
  format: 'opencollection-dir',
};

async function createWorkspace(resourceId = 'get-billing.yaml'): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'restura-ows-cli-run-'));
  roots.push(root);
  await writeFile(
    join(root, 'opencollection.yml'),
    'opencollection: "1.0.0"\ninfo:\n  name: OWS CLI\n  version: "1.0.0"\n'
  );
  const bindings: OwsBindings = {
    version: 1,
    tasks: {
      '/do/0/getBilling': {
        kind: 'saved-request',
        call: 'http',
        resourceId,
      },
    },
  };
  const layout: OwsLayout = { version: 1, nodes: { '/do/0/getBilling': { x: 0, y: 0 } } };
  await saveOwsWorkflowArtifact(
    root,
    'billing',
    {
      document: { dsl: '1.0.3', namespace: 'restura', name: 'billing', version: '1.0.0' },
      do: [
        {
          getBilling: {
            call: 'http',
            with: { method: 'GET', endpoint: { uri: 'restura://saved-request' } },
            timeout: { after: { milliseconds: 25 } },
          },
        },
      ],
    },
    bindings,
    layout
  );
  return root;
}

describe('runOwsWorkspaceWorkflow', () => {
  it('resolves only the bound saved HTTP request and dispatches it through the CLI HTTP executor', async () => {
    const root = await createWorkspace();
    const executeHttp = vi.fn().mockResolvedValue({
      status: 200,
      passed: true,
      durationMs: 1,
      bodyBytes: 2,
    });

    const result = await runOwsWorkspaceWorkflow(
      root,
      'billing',
      { variables: { tenant: 'acme' }, timeoutMs: 1_000, allowLocalhost: false },
      { loadCollection: vi.fn().mockResolvedValue(loadedCollection), executeHttp }
    );

    expect(executeHttp).toHaveBeenCalledWith(
      request,
      expect.objectContaining({
        vars: { tenant: 'acme' },
        timeoutMs: 25,
        allowLocalhost: false,
        signal: expect.any(AbortSignal),
      })
    );
    expect(result).toMatchObject({
      status: 'success',
      variables: { getBilling: { status: 200, passed: true } },
    });
  });

  it('fails closed before dispatch when a binding no longer resolves to a saved request', async () => {
    const root = await createWorkspace();
    const executeHttp = vi.fn();

    await expect(
      runOwsWorkspaceWorkflow(
        root,
        'billing',
        { variables: {}, timeoutMs: 1_000, allowLocalhost: false },
        {
          loadCollection: vi.fn().mockResolvedValue({ ...loadedCollection, requests: [] }),
          executeHttp,
        }
      )
    ).resolves.toMatchObject({
      status: 'failed',
      steps: [
        expect.objectContaining({
          error: 'OWS binding get-billing.yaml does not resolve to a saved request.',
        }),
      ],
    });
    expect(executeHttp).not.toHaveBeenCalled();
  });

  it('fails closed before dispatch when a binding resolves to a non-HTTP request', async () => {
    const root = await createWorkspace();
    const executeHttp = vi.fn();
    const grpcRequest = { ...request, type: 'grpc' as const };

    await expect(
      runOwsWorkspaceWorkflow(
        root,
        'billing',
        { variables: {}, timeoutMs: 1_000, allowLocalhost: false },
        {
          loadCollection: vi
            .fn()
            .mockResolvedValue({ ...loadedCollection, requests: [grpcRequest] }),
          executeHttp,
        }
      )
    ).resolves.toMatchObject({
      status: 'failed',
      steps: [
        expect.objectContaining({ error: 'OWS binding get-billing.yaml is not an HTTP request.' }),
      ],
    });
    expect(executeHttp).not.toHaveBeenCalled();
  });

  it('fails the OWS run when the saved HTTP request reports an unsuccessful outcome', async () => {
    const root = await createWorkspace();

    const result = await runOwsWorkspaceWorkflow(
      root,
      'billing',
      { variables: {}, timeoutMs: 1_000, allowLocalhost: false },
      {
        loadCollection: vi.fn().mockResolvedValue(loadedCollection),
        executeHttp: vi.fn().mockResolvedValue({
          status: 500,
          passed: false,
          durationMs: 1,
          bodyBytes: 0,
        }),
      }
    );

    expect(result).toMatchObject({
      status: 'failed',
      steps: [
        {
          taskPath: '/do/0/getBilling',
          status: 'failed',
          error: 'Saved request "get-billing.yaml" returned 500.',
        },
      ],
    });
  });

  it('gives a parsed body, as the app does, and warns that scripts are not run', async () => {
    const root = await createWorkspace();
    const scripted: LoadedRequest = {
      ...request,
      request: { ...request.request, testScript: 'pm.environment.set("t", "1")' } as HttpRequest,
    };
    const warn = vi.fn();
    const result = await runOwsWorkspaceWorkflow(
      root,
      'billing',
      { variables: {}, timeoutMs: 1_000, allowLocalhost: false },
      {
        loadCollection: vi.fn().mockResolvedValue({ ...loadedCollection, requests: [scripted] }),
        executeHttp: vi.fn().mockResolvedValue({
          status: 200,
          passed: true,
          durationMs: 1,
          bodyBytes: 13,
          responseHeaders: { 'content-type': 'application/json' },
          responseBody: '{"token":"t"}',
        }),
        warn,
      }
    );
    expect(result.variables.getBilling).toMatchObject({
      body: { token: 't' },
      responseBody: '{"token":"t"}',
      headers: { 'content-type': 'application/json' },
      passed: true,
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain('Skipped on "Get billing"');
  });

  it('warns once up front when a bound request has a keyless saved client certificate', async () => {
    const root = await createWorkspace();
    const keyless: LoadedRequest = {
      ...request,
      request: {
        ...request.request,
        settings: { clientCert: { format: 'pem', cert: '-----BEGIN CERTIFICATE-----' } },
      } as LoadedRequest['request'],
    };
    const warn = vi.fn();
    const executeHttp = vi
      .fn()
      .mockResolvedValue({ status: 200, passed: true, durationMs: 1, bodyBytes: 2 });
    await runOwsWorkspaceWorkflow(
      root,
      'billing',
      { variables: {}, timeoutMs: 1_000, allowLocalhost: false },
      {
        loadCollection: vi.fn().mockResolvedValue({ ...loadedCollection, requests: [keyless] }),
        executeHttp,
        warn,
      }
    );
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toMatch(/request "Get billing" has no private key/);
    expect(warn.mock.calls[0]?.[0]).toMatch(/Workflow runs cannot supply a certificate/);
    expect(warn.mock.calls[0]?.[0]).not.toMatch(/--client-cert/);
    expect(executeHttp).toHaveBeenCalledTimes(1);
  });

  it('writes the same reference as the app for names with slashes and punctuation', () => {
    const ref = (folderPath: string[], name: string) =>
      toOwsResourceId({ folderPath, relativePath: [...folderPath, name].join('/') });

    expect(ref([], 'Get / one')).toBe('Get%20%2F%20one');
    expect(ref(['A/B'], 'Get user (v2)')).toBe('A%2FB/Get%20user%20%28v2%29');
    // A path that does not start with its folders is taken as the name.
    expect(toOwsResourceId({ folderPath: ['Users'], relativePath: 'Get' })).toBe('Users/Get');
  });

  it('resolves percent-encoded logical OpenCollection request paths', async () => {
    const root = await createWorkspace('Users/Saved%20request');
    const nestedRequest: LoadedRequest = {
      ...request,
      relativePath: 'Users/Saved request',
      folderPath: ['Users'],
    };
    const executeHttp = vi.fn().mockResolvedValue({
      status: 200,
      passed: true,
      durationMs: 1,
      bodyBytes: 0,
    });

    await expect(
      runOwsWorkspaceWorkflow(
        root,
        'billing',
        { variables: {}, timeoutMs: 1_000, allowLocalhost: false },
        {
          loadCollection: vi
            .fn()
            .mockResolvedValue({ ...loadedCollection, requests: [nestedRequest] }),
          executeHttp,
        }
      )
    ).resolves.toMatchObject({ status: 'success' });
    expect(executeHttp).toHaveBeenCalledWith(nestedRequest, expect.any(Object));
  });

  it('caps an OWS task timeout at the CLI workflow timeout', async () => {
    const root = await createWorkspace();
    const executeHttp = vi.fn().mockResolvedValue({
      status: 200,
      passed: true,
      durationMs: 1,
      bodyBytes: 0,
    });

    await runOwsWorkspaceWorkflow(
      root,
      'billing',
      { variables: {}, timeoutMs: 10, allowLocalhost: false },
      { loadCollection: vi.fn().mockResolvedValue(loadedCollection), executeHttp }
    );

    expect(executeHttp).toHaveBeenCalledWith(request, expect.objectContaining({ timeoutMs: 10 }));
  });

  it('enforces the CLI workflow cap for non-HTTP controls', async () => {
    const root = await createWorkspace();
    await saveOwsWorkflowArtifact(
      root,
      'waiter',
      {
        document: { dsl: '1.0.3', namespace: 'restura', name: 'waiter', version: '1.0.0' },
        do: [{ wait: { wait: { milliseconds: 25 } } }],
      },
      { version: 1, tasks: {} },
      { version: 1, nodes: { '/do/0/wait': { x: 0, y: 0 } } }
    );

    await expect(
      runOwsWorkspaceWorkflow(
        root,
        'waiter',
        { variables: {}, timeoutMs: 1, allowLocalhost: false },
        { loadCollection: vi.fn().mockResolvedValue(loadedCollection), executeHttp: vi.fn() }
      )
    ).resolves.toMatchObject({
      status: 'failed',
      steps: [{ taskPath: '/do/0/wait', error: 'OWS workflow timed out.' }],
    });
  });

  it('fails closed before dispatch when the OWS method does not match the saved request', async () => {
    const root = await createWorkspace();
    const executeHttp = vi.fn();
    const postRequest = { ...request, request: { ...request.request, method: 'POST' as const } };

    await expect(
      runOwsWorkspaceWorkflow(
        root,
        'billing',
        { variables: {}, timeoutMs: 1_000, allowLocalhost: false },
        {
          loadCollection: vi
            .fn()
            .mockResolvedValue({ ...loadedCollection, requests: [postRequest] }),
          executeHttp,
        }
      )
    ).resolves.toMatchObject({
      status: 'failed',
      steps: [expect.objectContaining({ error: expect.stringContaining('does not match') })],
    });
    expect(executeHttp).not.toHaveBeenCalled();
  });

  it('requires explicit CLI authorization before dispatching a saved GraphQL mutation', async () => {
    const root = await createWorkspace();
    await saveOwsWorkflowArtifact(
      root,
      'mutation',
      {
        document: { dsl: '1.0.3', namespace: 'restura', name: 'mutation', version: '1.0.0' },
        do: [
          {
            update: {
              call: 'http',
              with: { method: 'POST', endpoint: { uri: 'restura://saved-request' } },
            },
          },
        ],
      },
      {
        version: 1,
        tasks: {
          '/do/0/update': {
            kind: 'saved-request',
            call: 'http',
            protocol: 'graphql',
            resourceId: 'get-billing.yaml',
          },
        },
      },
      { version: 1, nodes: { '/do/0/update': { x: 0, y: 0 } } }
    );
    const graphqlRequest: LoadedRequest = {
      ...request,
      request: {
        ...request.request,
        method: 'POST',
        body: {
          type: 'graphql',
          raw: JSON.stringify({
            query: 'mutation Update { update { id } }',
            operationName: 'Update',
          }),
        },
      },
    };
    const executeHttp = vi.fn();

    await expect(
      runOwsWorkspaceWorkflow(
        root,
        'mutation',
        { variables: {}, timeoutMs: 1_000, allowLocalhost: false, allowMutations: false },
        {
          loadCollection: vi
            .fn()
            .mockResolvedValue({ ...loadedCollection, requests: [graphqlRequest] }),
          executeHttp,
        }
      )
    ).rejects.toThrow('--allow-mutations');
    expect(executeHttp).not.toHaveBeenCalled();
  });
});

describe('runOwsWorkspaceWorkflow unresolvable variables', () => {
  it('refuses a saved request using a private variable with no value; nothing is fetched', async () => {
    const root = await createWorkspace();
    const fetcher = vi.fn<Fetcher>();
    const privateRequest: LoadedRequest = {
      ...request,
      request: {
        ...(request.request as HttpRequest),
        headers: [{ id: 'h', key: 'Authorization', value: 'Bearer {{token}}', enabled: true }],
      },
      privateVariableNames: ['token'],
    };

    const result = await runOwsWorkspaceWorkflow(
      root,
      'billing',
      { variables: {}, timeoutMs: 1_000, allowLocalhost: false, fetcher },
      {
        loadCollection: vi
          .fn()
          .mockResolvedValue({ ...loadedCollection, requests: [privateRequest] }),
        executeHttp,
      }
    );
    expect(fetcher).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      status: 'failed',
      steps: [{ taskPath: '/do/0/getBilling', status: 'failed' }],
    });
    expect(result.steps[0]?.error).toMatch(/Private variable "token" is unavailable/);
  });
});

describe('runOwsWorkspaceWorkflow variable layering (app parity)', () => {
  async function createLayeredWorkspace(): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), 'restura-ows-cli-vars-'));
    roots.push(root);
    await writeFile(
      join(root, 'opencollection.yml'),
      'opencollection: "1.0.0"\ninfo:\n  name: OWS CLI\n  version: "1.0.0"\n'
    );
    const taskPath = '/do/1/getBilling';
    await saveOwsWorkflowArtifact(
      root,
      'billing',
      {
        document: { dsl: '1.0.3', namespace: 'restura', name: 'billing', version: '1.0.0' },
        do: [
          { prepare: { set: { stepValue: 'from-step', both: 'from-step' } } },
          {
            getBilling: {
              if: '${.featureFlag}',
              call: 'http',
              with: { method: 'GET', endpoint: { uri: 'restura://saved-request' } },
            },
          },
        ],
      },
      {
        version: 1,
        tasks: {
          [taskPath]: { kind: 'saved-request', call: 'http', resourceId: 'get-billing.yaml' },
        },
      },
      { version: 1, nodes: { '/do/0/prepare': { x: 0, y: 0 }, [taskPath]: { x: 0, y: 1 } } }
    );
    return root;
  }

  const layeredCollection: LoadedCollection = {
    ...loadedCollection,
    meta: {
      name: 'OWS CLI',
      variables: [
        { key: 'featureFlag', value: 'on', enabled: true },
        { key: 'region', value: 'collection-region', enabled: true },
        { key: 'folderWins', value: 'collection', enabled: true },
        { key: 'disabled', value: 'nope', enabled: false },
      ],
    },
    requests: [{ ...request, folderVariables: { folderWins: 'folder', both: 'folder' } }],
  };

  const okOutcome = { status: 200, passed: true, durationMs: 1, bodyBytes: 2 };

  it('seeds with --env < collection, then folder vars, then step-produced values', async () => {
    const root = await createLayeredWorkspace();
    const executeHttp = vi.fn().mockResolvedValue(okOutcome);

    const result = await runOwsWorkspaceWorkflow(
      root,
      'billing',
      {
        variables: { region: 'env-region', envOnly: 'env' },
        timeoutMs: 1_000,
        allowLocalhost: false,
      },
      { loadCollection: vi.fn().mockResolvedValue(layeredCollection), executeHttp }
    );

    expect(result.status).toBe('success');
    expect(executeHttp).toHaveBeenCalledTimes(1);
    const vars = executeHttp.mock.calls[0]?.[1].vars as Record<string, string>;
    expect(vars).toMatchObject({
      envOnly: 'env',
      // collection beats --env, as in `restura run` and the app
      region: 'collection-region',
      featureFlag: 'on',
      // an ancestor folder beats the collection
      folderWins: 'folder',
      // a value a prior workflow step produced beats the folder
      both: 'from-step',
      stepValue: 'from-step',
    });
    expect(vars).not.toHaveProperty('disabled');
  });

  it('evaluates `if:` conditions against collection variables', async () => {
    const root = await createLayeredWorkspace();
    const executeHttp = vi.fn().mockResolvedValue(okOutcome);
    const withoutFlag: LoadedCollection = {
      ...layeredCollection,
      meta: { name: 'OWS CLI', variables: [] },
    };

    const skipped = await runOwsWorkspaceWorkflow(
      root,
      'billing',
      { variables: {}, timeoutMs: 1_000, allowLocalhost: false },
      { loadCollection: vi.fn().mockResolvedValue(withoutFlag), executeHttp }
    );
    expect(skipped.steps.find((s) => s.taskPath === '/do/1/getBilling')?.status).toBe('skipped');
    expect(executeHttp).not.toHaveBeenCalled();

    await runOwsWorkspaceWorkflow(
      root,
      'billing',
      { variables: {}, timeoutMs: 1_000, allowLocalhost: false },
      { loadCollection: vi.fn().mockResolvedValue(layeredCollection), executeHttp }
    );
    expect(executeHttp).toHaveBeenCalledTimes(1);
  });
});
