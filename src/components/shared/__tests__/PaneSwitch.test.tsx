import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { PaneSwitch, useShowResponsePane } from '@/components/shared/PaneSwitch';
import { useRequestStore } from '@/store/useRequestStore';

function ResultArrives() {
  const showResponse = useShowResponsePane();
  return (
    <button type="button" onClick={showResponse}>
      deliver
    </button>
  );
}

function renderPanes() {
  return render(
    <PaneSwitch>
      <div>
        builder <ResultArrives />
      </div>
      <div>viewer</div>
    </PaneSwitch>
  );
}

const shown = () => screen.getByRole('radio', { checked: true }).textContent;

beforeEach(() => {
  useRequestStore.setState({ activeTabId: 'a', isLoading: false });
});

describe('PaneSwitch', () => {
  it('starts on the request, with both panes mounted', () => {
    renderPanes();
    expect(shown()).toBe('Request');
    expect(screen.getByText('viewer').closest('.hidden')).not.toBeNull();
    expect(screen.getByText('builder').closest('.hidden')).toBeNull();
  });

  it('switches by hand', async () => {
    renderPanes();
    await userEvent.click(screen.getByRole('radio', { name: 'Response' }));
    expect(screen.getByText('viewer').closest('.hidden')).toBeNull();
    expect(screen.getByText('builder').closest('.hidden')).not.toBeNull();
  });

  it('brings the response forward when a request is sent', () => {
    renderPanes();
    act(() => useRequestStore.setState({ isLoading: true }));
    expect(shown()).toBe('Response');
    act(() => useRequestStore.setState({ isLoading: false }));
    expect(shown()).toBe('Response');
  });

  it('starts another tab on its request', () => {
    renderPanes();
    act(() => useRequestStore.setState({ isLoading: true }));
    act(() => useRequestStore.setState({ activeTabId: 'b', isLoading: false }));
    expect(shown()).toBe('Request');
  });

  it('lets a pane bring the response forward', async () => {
    renderPanes();
    await userEvent.click(screen.getByRole('button', { name: 'deliver' }));
    expect(shown()).toBe('Response');
  });

  it('is harmless beside a split', async () => {
    render(<ResultArrives />);
    await userEvent.click(screen.getByRole('button', { name: 'deliver' }));
    expect(screen.queryByRole('radio')).toBeNull();
  });
});
