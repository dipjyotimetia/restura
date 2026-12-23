import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkflowStore } from '@/store/useWorkflowStore';
import { WorkflowManager } from '../WorkflowManager';

describe('WorkflowManager empty state', () => {
  beforeEach(() => {
    useWorkflowStore.setState({ workflows: [] });
  });

  it('explains workflows and offers a New workflow button that opens the create dialog', async () => {
    const user = userEvent.setup();
    render(
      <WorkflowManager collectionId="c1" onSelectWorkflow={vi.fn()} onRunWorkflow={vi.fn()} />
    );
    expect(
      screen.getByText('Chain saved requests, passing values from one response into the next.')
    ).toBeInTheDocument();
    expect(screen.queryByText('No workflows yet')).toBeNull();
    // The header icon button and the empty-state button share the name; the latter has text.
    const button = screen
      .getAllByRole('button', { name: 'New workflow' })
      .find((b) => b.textContent?.includes('New workflow'));
    expect(button).toBeDefined();
    await user.click(button as HTMLElement);
    expect(await screen.findByRole('dialog', { name: 'Create workflow' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Workflow name' })).toBeInTheDocument();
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
    const dialog = await screen.findByRole('dialog', { name: 'Create workflow' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Workflow name' }), 'my  FLOW');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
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
    const dialog = await screen.findByRole('dialog', { name: 'Create workflow' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Workflow name' }), 'My Flow');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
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
    const dialog = await screen.findByRole('dialog', { name: 'Rename workflow' });
    const input = within(dialog).getByRole('textbox');
    await user.clear(input);
    await user.type(input, 'My Flow');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(names()).toEqual(['my-flow', 'other']);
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
    await screen.findByRole('dialog', { name: 'Rename workflow' });
    await user.keyboard('{Escape}');
    await user.click(await screen.findByRole('button', { name: 'New workflow' }));
    expect(within(await screen.findByRole('dialog')).getByRole('textbox')).toHaveValue('');
  });
});
