import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkflowStore } from '@/store/useWorkflowStore';
import { WorkflowManager } from '../WorkflowManager';

describe('WorkflowManager empty state', () => {
  beforeEach(() => {
    useWorkflowStore.setState({ workflows: [] });
  });

  it('offers a New workflow button that names the workflow in the list', async () => {
    const user = userEvent.setup();
    render(
      <WorkflowManager collectionId="c1" onSelectWorkflow={vi.fn()} onRunWorkflow={vi.fn()} />
    );
    expect(screen.getByText('No workflows yet.')).toBeInTheDocument();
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
    await user.click(screen.getByRole('button', { name: 'Workflow actions for my-flow' }));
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
