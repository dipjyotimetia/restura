import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { protocolRegistry } from '@/features/registry/registry';
import { useCollectionStore } from '@/store/useCollectionStore';
import type { OwsStoredWorkflow } from '@/store/useWorkflowStore';
import { WorkflowExecutor } from '../WorkflowExecutor';

const runRequest = vi.fn();
const PATH = '/do/1/each/do/0/get';

const workflow: OwsStoredWorkflow = {
  id: 'w',
  collectionId: 'c',
  document: {
    document: { dsl: '1.0.3', namespace: 'restura', name: 'Loop', version: '1.0.0' },
    do: [
      { list: { set: { ids: [1, 2, 3] } } },
      {
        each: {
          for: { each: 'id', in: '${.ids}' },
          do: [
            {
              get: {
                call: 'http',
                with: { method: 'GET', endpoint: { uri: 'restura://saved-request' } },
              },
            },
          ],
        },
      },
      { after: { set: { done: true } } },
    ],
  } as OwsStoredWorkflow['document'],
  bindings: {
    version: 1,
    tasks: { [PATH]: { kind: 'saved-request', call: 'http', resourceId: 'Get' } },
  },
  layout: { version: 1, nodes: {} },
  createdAt: 1,
  updatedAt: 1,
};

const row = (path: string) => {
  const item = screen.getByTitle(path).closest('li');
  if (!item) throw new Error(`no row for ${path}`);
  return within(item);
};

describe('WorkflowExecutor', () => {
  beforeEach(() => {
    runRequest.mockReset();
    vi.spyOn(protocolRegistry, 'get').mockReturnValue({
      id: 'http',
      label: 'HTTP',
      tabType: 'http',
      defaultRequest: vi.fn(),
      runRequest,
    });
    useCollectionStore.setState({
      collections: [
        {
          id: 'c',
          name: 'C',
          items: [
            {
              id: 'i',
              name: 'Get',
              type: 'request',
              request: {
                id: 'r',
                name: 'Get',
                type: 'http',
                method: 'GET',
                url: 'https://example.test',
                headers: [],
                params: [],
                body: { type: 'none' },
                auth: { type: 'none' },
              },
            },
          ],
        },
      ],
    } as never);
  });

  it('says which run of a loop failed and why, and what never ran', async () => {
    runRequest.mockImplementation(async () => ({
      status: runRequest.mock.calls.length === 2 ? 500 : 200,
      headers: {},
      body: '',
    }));
    render(<WorkflowExecutor workflow={workflow} open onOpenChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Run workflow' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'get (iteration 2): Saved request "Get" returned 500.'
    );
    expect(row(PATH).getByText('failed (1 of 2 runs)')).toBeInTheDocument();
    expect(
      row(PATH).getByText('Iteration 2: Saved request "Get" returned 500.')
    ).toBeInTheDocument();
    expect(row('/do/2/after').getByText('not run')).toBeInTheDocument();
    expect(screen.getByText('Run failed')).toHaveAttribute('role', 'status');
    // A block is listed by its name, set in under the block it is part of.
    expect(row(PATH).getByText('get')).toBeInTheDocument();
    expect(screen.getByTitle(PATH).closest('li')).toHaveStyle({ marginLeft: '16px' });
    expect(screen.getByTitle('/do/2/after').closest('li')).toHaveStyle({ marginLeft: '0px' });
  });

  it('counts the runs of a loop that went well, and tells its owner when it is closed', async () => {
    runRequest.mockResolvedValue({ status: 200, headers: {}, body: '' });
    const onOpenChange = vi.fn();
    render(<WorkflowExecutor workflow={workflow} open onOpenChange={onOpenChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Run workflow' }));
    expect(await row(PATH).findByText('success (3 runs)')).toBeInTheDocument();
    expect(await screen.findByText('Run succeeded')).toHaveAttribute('role', 'status');
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('does not count a loop run left out by an `if` as one that ran', async () => {
    runRequest.mockResolvedValue({ status: 200, headers: {}, body: '' });
    const [list, each, after] = structuredClone(workflow.document.do) as Record<
      string,
      { do?: Array<Record<string, object>> }
    >[];
    const get = each?.each?.do?.[0]?.get;
    Object.assign(get ?? {}, { if: '${.id} != 2' });
    const document = { ...workflow.document, do: [list, each, after] };
    render(
      <WorkflowExecutor
        workflow={{ ...workflow, document } as OwsStoredWorkflow}
        open
        onOpenChange={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Run workflow' }));
    expect(await row(PATH).findByText('success (2 of 3 runs, 1 skipped)')).toBeInTheDocument();
  });

  it('says that a request its script skipped did not run', async () => {
    runRequest.mockImplementation(async (_request, ctx) => {
      ctx.onScriptResult({
        preRequest: { success: true, logs: [], errors: [], execution: { skipRequested: true } },
      });
      return { status: 0, headers: {}, body: '' };
    });
    render(<WorkflowExecutor workflow={workflow} open onOpenChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Run workflow' }));
    expect(await row(PATH).findByText('skipped (3 runs)')).toHaveClass('text-warning');
  });

  it('asks before running a GraphQL mutation, again each time it is opened', async () => {
    const { collections } = useCollectionStore.getState();
    const saved = structuredClone(collections[0]?.items[0]) as { request: object };
    saved.request = {
      ...saved.request,
      method: 'POST',
      body: { type: 'graphql', raw: 'mutation Drop { dropAll }' },
    };
    useCollectionStore.setState({ collections: [{ ...collections[0], items: [saved] }] } as never);
    runRequest.mockResolvedValue({ status: 200, headers: {}, body: '{"data":{}}' });
    const call = {
      call: 'http',
      with: { method: 'POST', endpoint: { uri: 'restura://saved-request' } },
    };
    const mutating = {
      ...workflow,
      document: { ...workflow.document, do: [{ drop: call }] },
      bindings: {
        version: 1,
        tasks: {
          '/do/0/drop': {
            kind: 'saved-request',
            call: 'http',
            protocol: 'graphql',
            resourceId: 'Get',
          },
        },
      },
    } as unknown as OwsStoredWorkflow;
    render(<WorkflowExecutor workflow={mutating} open onOpenChange={vi.fn()} />);
    const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
    const warning = () => screen.queryByText('This workflow will run GraphQL mutations.');

    press('Run workflow');
    expect(warning()?.parentElement).toHaveTextContent('Drop');
    press('Cancel');
    expect(warning()).toBeNull();
    press('Run workflow');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(warning()).toBeNull();
    expect(runRequest).not.toHaveBeenCalled();

    press('Run workflow');
    press('Run mutations');
    await vi.waitFor(() => expect(runRequest).toHaveBeenCalledTimes(1));
    expect(await row('/do/0/drop').findByText('success')).toBeInTheDocument();
  });

  it('shows progress while a request is still out', async () => {
    let answer: ((response: unknown) => void) | undefined;
    runRequest.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const onOpenChange = vi.fn();
    render(<WorkflowExecutor workflow={workflow} open onOpenChange={onOpenChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Run workflow' }));

    await vi.waitFor(() => expect(row(PATH).getByText('running…')).toBeInTheDocument());
    expect(row('/do/0/list').getByText('success')).toBeInTheDocument();
    expect(row('/do/2/after').getByText('pending')).toBeInTheDocument();
    // Closing must not quietly cancel what is running.
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onOpenChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Stop and close' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    answer?.({ status: 200, headers: {}, body: '' });
    expect(await screen.findByRole('alert')).toHaveTextContent(/stopped/);
  });
});
