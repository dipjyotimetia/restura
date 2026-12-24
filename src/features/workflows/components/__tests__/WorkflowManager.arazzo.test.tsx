import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useArazzoWorkflowStore } from '@/store/useArazzoWorkflowStore';
import { type OwsStoredWorkflow, useWorkflowStore } from '@/store/useWorkflowStore';
import { exportWorkflow } from '../../lib/workflowIO';
import { WorkflowManager } from '../WorkflowManager';

const { toast } = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));
vi.mock('sonner', () => ({ toast }));

const FIXTURES = join(__dirname, '../../../../../shared/arazzo/__tests__/fixtures');
const fixture = (name: string) =>
  new File([readFileSync(join(FIXTURES, name), 'utf8')], name, { type: 'application/yaml' });

const MINI = `arazzo: 1.1.0
info: { title: Mini, version: 1.0.0 }
sourceDescriptions:
  - name: api
    url: ./api.openapi.yaml
    type: openapi
workflows:
  - workflowId: ping
    steps:
      - stepId: get
        operationId: getPing
`;

const renderManager = (handlers = { onSelectWorkflow: vi.fn(), onRunWorkflow: vi.fn() }) => {
  render(<WorkflowManager collectionId="c1" {...handlers} />);
  return handlers;
};
const importInput = () => screen.getByLabelText('Import workflow') as HTMLInputElement;
const arazzoDocs = () => useArazzoWorkflowStore.getState().documents;

beforeEach(() => {
  useWorkflowStore.setState({ workflows: [] });
  useArazzoWorkflowStore.setState({ documents: [] });
  for (const fn of Object.values(toast)) fn.mockClear();
});

describe('WorkflowManager import of a name in use', () => {
  it('numbers the copy instead of adding a second workflow of that name', async () => {
    const user = userEvent.setup();
    const store = useWorkflowStore.getState();
    const original = store.createNewWorkflow('Login', 'c1');
    store.addWorkflow(original);
    renderManager();
    const file = new File([exportWorkflow(original)], 'login.ows.json', {
      type: 'application/json',
    });
    await user.upload(importInput(), file);
    await waitFor(() => expect(useWorkflowStore.getState().workflows).toHaveLength(2));
    expect(useWorkflowStore.getState().workflows.map((w) => w.document.document.name)).toEqual([
      'login',
      'login-2',
    ]);
  });
});

describe('WorkflowManager Arazzo import', () => {
  it('imports an Arazzo file with its sources and lists it instead of the empty state', async () => {
    const user = userEvent.setup();
    renderManager();
    await user.upload(importInput(), [
      fixture('cross-protocol.arazzo.yaml'),
      fixture('shop.openapi.yaml'),
      fixture('shop-events.asyncapi.yaml'),
    ]);
    await waitFor(() => expect(arazzoDocs()).toHaveLength(1));
    expect(arazzoDocs()[0]).toMatchObject({ collectionId: 'c1' });
    expect(toast.success).toHaveBeenCalledWith(
      'Imported Arazzo "Order to shipment across HTTP, Kafka and MQTT"'
    );
    expect(
      screen.queryByText('Chain saved requests, passing values from one response into the next.')
    ).toBeNull();
    expect(screen.getByText('Order to shipment across HTTP, Kafka and MQTT')).toBeInTheDocument();
    // The input is cleared so the same file can be picked again.
    expect(importInput().value).toBe('');
  });

  it('warns with issue counts when sources are missing', async () => {
    const user = userEvent.setup();
    renderManager();
    await user.upload(importInput(), [fixture('cross-protocol.arazzo.yaml')]);
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        'Imported Arazzo "Order to shipment across HTTP, Kafka and MQTT" with 3 errors and 2 warnings; see Validation issues.'
      )
    );
    await user.upload(importInput(), [new File([MINI], 'mini.arazzo.yaml')]);
    await waitFor(() =>
      expect(toast.warning).toHaveBeenLastCalledWith(
        'Imported Arazzo "Mini" with 1 error and 1 warning; see Validation issues.'
      )
    );
  });

  it('does nothing when the file picker is cancelled', () => {
    renderManager();
    fireEvent.change(importInput(), { target: { files: [] } });
    expect(arazzoDocs()).toEqual([]);
    expect(useWorkflowStore.getState().workflows).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('names an untitled Arazzo document by its file name', async () => {
    const user = userEvent.setup();
    renderManager();
    const untitled = MINI.replace(
      'info: { title: Mini, version: 1.0.0 }',
      'info: { version: 1.0.0 }'
    );
    await user.upload(importInput(), [new File([untitled], 'untitled.arazzo.yaml')]);
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        expect.stringContaining('Imported Arazzo "untitled.arazzo.yaml"')
      )
    );
  });

  it('reports an Arazzo import whose source cannot be parsed', async () => {
    const user = userEvent.setup();
    renderManager();
    await user.upload(importInput(), [
      fixture('cross-protocol.arazzo.yaml'),
      new File(['a: [unclosed'], 'shop.openapi.yaml'),
    ]);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/^Import failed — /))
    );
    expect(arazzoDocs()).toEqual([]);
  });
});

describe('WorkflowManager OWS workflows', () => {
  const seed = (name: string): OwsStoredWorkflow => {
    const store = useWorkflowStore.getState();
    const workflow = store.createNewWorkflow(name, 'c1');
    store.addWorkflow(workflow);
    return workflow;
  };
  const names = () => useWorkflowStore.getState().workflows.map((w) => w.document.document.name);

  it('imports an OWS artifact and opens it, or reports invalid JSON', async () => {
    const user = userEvent.setup();
    const source = useWorkflowStore.getState().createNewWorkflow('shared-flow', 'other');
    const handlers = renderManager();
    await user.upload(importInput(), new File([exportWorkflow(source)], 'flow.ows.json'));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Imported "shared-flow"'));
    expect(handlers.onSelectWorkflow).toHaveBeenCalledWith(
      expect.objectContaining({ collectionId: 'c1' })
    );
    expect(names()).toEqual(['shared-flow']);

    await user.upload(importInput(), new File(['{ nope'], 'bad.json'));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/^Import failed — /))
    );
    expect(names()).toEqual(['shared-flow']);
  });

  it('creates a workflow with Enter and ignores a blank name', async () => {
    const user = userEvent.setup();
    const handlers = renderManager();
    await user.click(screen.getAllByRole('button', { name: 'New workflow' })[0] as HTMLElement);
    const dialog = await screen.findByRole('dialog', { name: 'Create workflow' });
    const input = within(dialog).getByRole('textbox', { name: 'Workflow name' });
    await user.type(input, '   {Enter}');
    expect(names()).toEqual([]);
    await user.clear(input);
    await user.type(input, 'Checkout{Enter}');
    expect(names()).toEqual(['checkout']);
    expect(handlers.onSelectWorkflow).toHaveBeenCalledTimes(1);
  });

  it('runs, edits, renames, exports and deletes a workflow', async () => {
    const user = userEvent.setup();
    const workflow = seed('orders');
    useWorkflowStore.setState({
      workflows: [{ ...workflow, bindings: { version: 1, tasks: { call: {} } } as never }],
    });
    seed('plain');
    const handlers = renderManager();
    expect(screen.getByText('1 bound call')).toBeInTheDocument();
    expect(screen.getByText('0 bound calls')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Run workflow orders' }));
    expect(handlers.onRunWorkflow).toHaveBeenCalledWith(
      expect.objectContaining({ id: workflow.id })
    );
    await user.click(screen.getByRole('button', { name: 'Edit workflow orders' }));
    expect(handlers.onSelectWorkflow).toHaveBeenCalledWith(
      expect.objectContaining({ id: workflow.id })
    );

    await user.click(screen.getByRole('button', { name: 'Workflow actions for orders' }));
    await user.click(await screen.findByRole('menuitem', { name: /Rename/ }));
    await screen.findByRole('dialog', { name: 'Rename workflow' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await user.click(screen.getByRole('button', { name: 'Workflow actions for plain' }));
    await user.click(await screen.findByRole('menuitem', { name: /Rename/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Rename workflow' });
    await user.clear(within(dialog).getByRole('textbox'));
    await user.type(within(dialog).getByRole('textbox'), 'Plain V2{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(names()).toEqual(['orders', 'plain-v2']);

    const createObjectURL = vi.fn((_blob: Blob) => 'blob:ows');
    const original = { createObjectURL: URL.createObjectURL, revokeObjectURL: URL.revokeObjectURL };
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      await user.click(screen.getByRole('button', { name: 'Workflow actions for plain-v2' }));
      await user.click(await screen.findByRole('menuitem', { name: /Export workflow JSON/ }));
      const [anchor] = click.mock.instances as unknown as HTMLAnchorElement[];
      expect(anchor?.download).toBe('plain-v2.ows.json');
      expect(createObjectURL.mock.calls[0]?.[0].type).toBe('application/json');
    } finally {
      click.mockRestore();
      Object.assign(URL, original);
    }

    await user.click(screen.getByRole('button', { name: 'Workflow actions for plain-v2' }));
    await user.click(await screen.findByRole('menuitem', { name: /Delete/ }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent('“plain-v2” will be permanently deleted.');
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(names()).toEqual(['orders', 'plain-v2']);

    await user.click(screen.getByRole('button', { name: 'Workflow actions for plain-v2' }));
    await user.click(await screen.findByRole('menuitem', { name: /Delete/ }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' })
    );
    expect(names()).toEqual(['orders']);
  });

  it('reports a rename the store rejects', async () => {
    const user = userEvent.setup();
    seed('orders');
    const renameWorkflow = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error('reserved name');
      })
      .mockImplementationOnce(() => {
        throw 'nope';
      });
    useWorkflowStore.setState({ renameWorkflow });
    renderManager();
    await user.click(screen.getByRole('button', { name: 'Workflow actions for orders' }));
    await user.click(await screen.findByRole('menuitem', { name: /Rename/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Rename workflow' });
    const input = within(dialog).getByRole('textbox');
    await user.clear(input);
    await user.type(input, '  {Enter}');
    expect(renameWorkflow).not.toHaveBeenCalled();
    await user.clear(input);
    await user.type(input, 'next');
    const save = within(dialog).getByRole('button', { name: 'Save' });
    await user.click(save);
    expect(toast.error).toHaveBeenCalledWith('Rename failed — reserved name');
    await user.click(save);
    expect(toast.error).toHaveBeenLastCalledWith('Rename failed — invalid workflow name');
    // The dialog stays open so the name can be fixed.
    expect(screen.getByRole('dialog', { name: 'Rename workflow' })).toBeInTheDocument();
  });
});
