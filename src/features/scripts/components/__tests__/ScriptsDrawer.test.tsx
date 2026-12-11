import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ScriptsDrawer } from '@/features/scripts/components/ScriptsDrawer';
import { useRequestStore } from '@/store/useRequestStore';

function renderDrawer(props: { pre?: string; test?: string } = {}) {
  const onPre = vi.fn();
  const onTest = vi.fn();
  render(
    <ScriptsDrawer
      preRequestScript={props.pre ?? ''}
      testScript={props.test ?? ''}
      onPreRequestScriptChange={onPre}
      onTestScriptChange={onTest}
      hint="Runs with each call"
      action={<button type="button">Run</button>}
    />
  );
  return { onPre, onTest };
}

describe('ScriptsDrawer', () => {
  beforeEach(() => {
    useRequestStore.setState({ tabs: [], activeTabId: null, isLoading: false });
    useRequestStore.getState().createNewRequest('sse');
  });

  it('starts folded, with the hint, the action and a mark when a script exists', () => {
    renderDrawer({ test: "rs.test('a', () => {})" });
    expect(screen.getByRole('button', { name: /Scripts/ })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
    expect(screen.getByText('Runs with each call')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'has script' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Insert template/ })).not.toBeInTheDocument();
  });

  it('opens on the editor and writes the pre-request script', () => {
    const { onPre } = renderDrawer();
    fireEvent.click(screen.getByRole('button', { name: /Scripts/ }));
    fireEvent.click(screen.getByRole('button', { name: /Insert template/ }));
    expect(onPre).toHaveBeenCalledWith(expect.any(String));
  });

  it("shows the active tab's last test results, with a pass count on the badge", () => {
    const tabId = useRequestStore.getState().activeTabId!;
    useRequestStore.getState().setScriptResultForTab(tabId, {
      test: {
        success: true,
        logs: [],
        errors: [],
        variables: {},
        tests: [
          { name: 'ok', passed: true },
          { name: 'bad', passed: false, error: 'expected 1 to equal 2' },
        ],
      },
    });
    renderDrawer();
    fireEvent.click(screen.getByRole('button', { name: '1/2 passed' }));
    expect(screen.getByText('1 passed, 1 failed · 2 total')).toBeInTheDocument();
    expect(screen.getByText('expected 1 to equal 2')).toBeInTheDocument();
  });

  it('says no tests ran when the results view is empty', () => {
    renderDrawer();
    fireEvent.click(screen.getByRole('button', { name: /Scripts/ }));
    fireEvent.click(screen.getByRole('radio', { name: 'Test results' }));
    expect(screen.getByText('No tests ran for this response')).toBeInTheDocument();
  });
});
