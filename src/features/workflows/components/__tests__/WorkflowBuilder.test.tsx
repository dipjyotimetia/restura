import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkflowStore } from '@/store/useWorkflowStore';
import { WorkflowBuilder } from '../WorkflowBuilder';

// Monaco and React Flow have their own tests; here one button stands in for an edit.
vi.mock('../WorkflowJsonEditor', () => ({ WorkflowJsonEditor: () => null }));
vi.mock('../WorkflowCanvas', () => ({
  WorkflowCanvas: ({ model, onChange }: { model: object; onChange: (model: object) => void }) => (
    <button type="button" onClick={() => onChange({ ...model })}>
      Edit graph
    </button>
  ),
}));

function show() {
  const store = useWorkflowStore.getState();
  const workflow = store.createNewWorkflow('Login', 'c1');
  store.addWorkflow(workflow);
  const onOpenChange = vi.fn();
  const onRun = vi.fn();
  render(<WorkflowBuilder workflow={workflow} open onOpenChange={onOpenChange} onRun={onRun} />);
  return { onOpenChange, onRun };
}
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const close = () => fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

describe('WorkflowBuilder', () => {
  beforeEach(() => useWorkflowStore.setState({ workflows: [] }));

  it('closes at once when nothing changed', () => {
    const { onOpenChange } = show();
    expect(screen.getByRole('dialog', { name: 'Login' })).toBeInTheDocument();
    close();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('has one Close button, and it asks about unsaved changes too', () => {
    const { onOpenChange } = show();
    press('Edit graph');
    press('Close');
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('asks inside the editor before it drops unsaved changes', () => {
    const { onOpenChange } = show();
    press('Edit graph');
    close();
    const question = screen.getByRole('alertdialog');
    expect(screen.getByRole('dialog')).toContainElement(question);
    fireEvent.click(within(question).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();

    close();
    press('Discard changes');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('runs only what is saved, and says which it is', () => {
    const { onRun } = show();
    press('Edit graph');
    expect(screen.getByText('Unsaved changes. Save to run.')).toHaveAttribute('role', 'status');
    expect(screen.getByRole('button', { name: 'Run workflow' })).toBeDisabled();
    press('Save workflow');
    expect(screen.getByText('Saved')).toHaveAttribute('role', 'status');
    press('Run workflow');
    expect(onRun).toHaveBeenCalledOnce();
  });
});
