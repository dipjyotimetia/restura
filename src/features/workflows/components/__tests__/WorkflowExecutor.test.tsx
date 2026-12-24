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
  const item = screen.getByText(path, { selector: 'code' }).closest('li');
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
  });

  it('shows progress while a request is still out', async () => {
    let answer: ((response: unknown) => void) | undefined;
    runRequest.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    render(<WorkflowExecutor workflow={workflow} open onOpenChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Run workflow' }));

    await vi.waitFor(() => expect(row(PATH).getByText('running…')).toBeInTheDocument());
    expect(row('/do/0/list').getByText('success')).toBeInTheDocument();
    expect(row('/do/2/after').getByText('pending')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    answer?.({ status: 200, headers: {}, body: '' });
    expect(await screen.findByRole('alert')).toHaveTextContent(/stopped/);
  });
});
