import { render, screen } from '@testing-library/react';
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
