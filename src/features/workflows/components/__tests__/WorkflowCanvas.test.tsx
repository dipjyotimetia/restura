import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { WorkflowFlowModel } from '../../lib/owsFlowMapper';
import { WorkflowCanvas } from '../WorkflowCanvas';

const MODEL: WorkflowFlowModel = {
  blocks: [
    { id: 'b1', name: 'wait-1', kind: 'wait', position: { x: 0, y: 0 }, wait: { milliseconds: 0 } },
  ],
};

function Harness() {
  const [model, setModel] = useState(MODEL);
  return <WorkflowCanvas collectionId="c1" model={model} onChange={(next) => setModel(next)} />;
}

describe('WorkflowCanvas', () => {
  beforeAll(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
  });

  it('marks the end node as soon as the workflow gets an output', () => {
    render(<Harness />);
    expect(screen.getByText('END')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Output/ }));

    expect(screen.getByText('END · OUTPUT')).toBeInTheDocument();
  });
});
