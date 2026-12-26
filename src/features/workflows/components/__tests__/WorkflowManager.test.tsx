import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkflowStore, workflowTitle } from '@/store/useWorkflowStore';
import { WorkflowManager } from '../WorkflowManager';

describe('WorkflowManager with no workflows', () => {
  beforeEach(() => {
    useWorkflowStore.setState({ workflows: [] });
  });

  it('offers a New workflow button that names the workflow in the list', async () => {
    const user = userEvent.setup();
    render(
      <WorkflowManager collectionId="c1" onSelectWorkflow={vi.fn()} onRunWorkflow={vi.fn()} />
    );
    const button = screen.getByRole('button', { name: 'New workflow' });
    await user.click(button);
    // No dialog before the editor's own.
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Workflow name' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(button).toHaveFocus();
  });
});

describe('WorkflowManager names', () => {
  beforeEach(() => {
    const store = useWorkflowStore.getState();
    useWorkflowStore.setState({ workflows: [] });
    store.addWorkflow(store.createNewWorkflow('My Flow', 'c1'));
  });

  const names = () => useWorkflowStore.getState().workflows.map((w) => w.document.document.name);

  const titles = () => useWorkflowStore.getState().workflows.map(workflowTitle);

  it('de-duplicates a new name in the slug space the store persists', async () => {
    const user = userEvent.setup();
    render(
      <WorkflowManager collectionId="c1" onSelectWorkflow={vi.fn()} onRunWorkflow={vi.fn()} />
    );
    await user.click(screen.getByRole('button', { name: 'New workflow' }));
    const form = await screen.findByRole('form', { name: 'Create workflow' });
    await user.type(within(form).getByRole('textbox', { name: 'Workflow name' }), 'my  FLOW');
    await user.click(within(form).getByRole('button', { name: 'Create workflow' }));
    expect(names()).toEqual(['my-flow', 'my-flow-2']);
    expect(titles()).toEqual(['My Flow', 'my FLOW 2']);
  });

  it('shows the name as typed, and the id for a workflow without a title', () => {
    const store = useWorkflowStore.getState();
    store.addWorkflow(store.createNewWorkflow('plain-id', 'c1'));
    render(
      <WorkflowManager collectionId="c1" onSelectWorkflow={vi.fn()} onRunWorkflow={vi.fn()} />
    );
    expect(screen.getByRole('button', { name: 'Edit workflow My Flow' })).toHaveTextContent(
      'My Flow'
    );
    expect(screen.getByRole('button', { name: 'Edit workflow plain-id' })).toHaveTextContent(
      'plain-id'
    );
  });

  it('allows two titles that make the same id', async () => {
    const user = userEvent.setup();
    render(
      <WorkflowManager collectionId="c1" onSelectWorkflow={vi.fn()} onRunWorkflow={vi.fn()} />
    );
    for (const title of ['東京', '大阪']) {
      await user.click(screen.getByRole('button', { name: 'New workflow' }));
      await user.type(screen.getByRole('textbox', { name: 'Workflow name' }), `${title}{Enter}`);
    }
    expect(titles()).toEqual(['My Flow', '東京', '大阪']);
    expect(names()).toEqual(['my-flow', 'workflow', 'workflow-2']);
  });

  it('keeps counting past an existing suffixed slug', async () => {
    const store = useWorkflowStore.getState();
    store.addWorkflow(store.createNewWorkflow('my-flow-2', 'c1'));
    const user = userEvent.setup();
    render(
      <WorkflowManager collectionId="c1" onSelectWorkflow={vi.fn()} onRunWorkflow={vi.fn()} />
    );
    await user.click(screen.getByRole('button', { name: 'New workflow' }));
    const form = await screen.findByRole('form', { name: 'Create workflow' });
    await user.type(within(form).getByRole('textbox', { name: 'Workflow name' }), 'My Flow');
    await user.click(within(form).getByRole('button', { name: 'Create workflow' }));
    expect(names()).toEqual(['my-flow', 'my-flow-2', 'my-flow-3']);
  });

  it('refuses a rename whose slug collides with another workflow', async () => {
    const user = userEvent.setup();
    const store = useWorkflowStore.getState();
    store.addWorkflow(store.createNewWorkflow('other', 'c1'));
    render(
      <WorkflowManager collectionId="c1" onSelectWorkflow={vi.fn()} onRunWorkflow={vi.fn()} />
    );
    await user.click(screen.getByRole('button', { name: 'Workflow actions for other' }));
    await user.click(await screen.findByRole('menuitem', { name: /Rename/ }));
    const form = await screen.findByRole('form', { name: 'Rename workflow' });
    const input = within(form).getByRole('textbox');
    await user.clear(input);
    await user.type(input, 'My Flow');
    await user.click(within(form).getByRole('button', { name: 'Rename workflow' }));
    expect(names()).toEqual(['my-flow', 'other']);
  });

  it('moves on to a new name when a rename is left open', async () => {
    const user = userEvent.setup();
    render(
      <WorkflowManager collectionId="c1" onSelectWorkflow={vi.fn()} onRunWorkflow={vi.fn()} />
    );
    await user.click(screen.getByRole('button', { name: 'Workflow actions for My Flow' }));
    await user.click(await screen.findByRole('menuitem', { name: /Rename/ }));
    await user.click(screen.getByRole('button', { name: 'New workflow' }));
    expect(screen.queryByRole('form', { name: 'Rename workflow' })).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Workflow name' })).toHaveFocus();
  });

  it('opens New workflow empty after a cancelled rename', async () => {
    const user = userEvent.setup();
    const store = useWorkflowStore.getState();
    store.addWorkflow(store.createNewWorkflow('other', 'c1'));
    render(
      <WorkflowManager collectionId="c1" onSelectWorkflow={vi.fn()} onRunWorkflow={vi.fn()} />
    );
    await user.click(screen.getByRole('button', { name: 'Workflow actions for other' }));
    await user.click(await screen.findByRole('menuitem', { name: /Rename/ }));
    await screen.findByRole('form', { name: 'Rename workflow' });
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Edit workflow other' })).toHaveFocus();
    await user.click(await screen.findByRole('button', { name: 'New workflow' }));
    expect(screen.getByRole('textbox')).toHaveValue('');
  });
});
