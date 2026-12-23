import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ResponseTestsPanel } from '@/components/shared/ResponseTestsPanel';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useRequestStore } from '@/store/useRequestStore';
import { runtimeVariablesKey, useRuntimeVariablesStore } from '@/store/useRuntimeVariablesStore';
import type { ResponseVariable } from '@/types';
import ScriptsEditor from '../ScriptsEditor';

vi.mock('@/components/shared/CodeEditor', () => ({ default: () => null }));

function Harness({ initial = [] as ResponseVariable[], onRows = (_: ResponseVariable[]) => {} }) {
  const [rows, setRows] = useState(initial);
  return (
    <ScriptsEditor
      preRequestScript=""
      testScript=""
      onPreRequestScriptChange={() => {}}
      onTestScriptChange={() => {}}
      responseVariables={rows}
      onResponseVariablesChange={(next) => {
        setRows(next);
        onRows(next);
      }}
    />
  );
}

const open = () => fireEvent.click(screen.getByRole('radio', { name: /Response variables/ }));

describe('ResponseVariablesEditor', () => {
  beforeEach(() => {
    useRequestStore.setState({ tabs: [], activeTabId: null });
    useEnvironmentStore.setState({ environments: [], activeEnvironmentId: null });
    useRuntimeVariablesStore.setState({ byScope: {} });
  });

  it('adds, edits, disables and removes a row', () => {
    const onRows = vi.fn();
    render(<Harness onRows={onRows} />);
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Add variable' }));
    fireEvent.change(screen.getByLabelText('Name of variable 1'), { target: { value: 'token' } });
    fireEvent.change(screen.getByLabelText('Expression for token'), {
      target: { value: 'res.body.token' },
    });
    expect(onRows).toHaveBeenLastCalledWith([
      expect.objectContaining({
        name: 'token',
        expression: 'res.body.token',
        scope: 'runtime',
        enabled: true,
      }),
    ]);
    expect(screen.getByRole('img', { name: 'has variables' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Enable token' }));
    expect(onRows).toHaveBeenLastCalledWith([expect.objectContaining({ enabled: false })]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove token' }));
    expect(onRows).toHaveBeenLastCalledWith([]);
  });

  it('says when a scope has nowhere to save, and forgets session values', () => {
    useRuntimeVariablesStore.setState({
      byScope: { [runtimeVariablesKey(undefined, null)]: { token: 'secret-value' } },
    });
    render(
      <Harness
        initial={[
          { id: '1', name: 'a', expression: 'res.status', scope: 'environment', enabled: true },
        ]}
      />
    );
    open();
    expect(screen.getByRole('status')).toHaveTextContent(/No environment is active/);
    expect(screen.queryByText(/secret-value/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Forget values' }));
    expect(screen.queryByText(/Set this session/)).not.toBeInTheDocument();
  });

  it('is absent for a protocol that does not support it', () => {
    render(
      <ScriptsEditor
        preRequestScript=""
        testScript=""
        onPreRequestScriptChange={() => {}}
        onTestScriptChange={() => {}}
      />
    );
    expect(screen.queryByRole('radio', { name: /Response variables/ })).not.toBeInTheDocument();
  });

  it('the Tests panel lists what was set and why one was not', () => {
    render(
      <ResponseTestsPanel
        result={{
          success: true,
          logs: [],
          errors: [],
          variables: { token: 'secret-value' },
          responseVariables: [
            { id: 'token', name: 'token', scope: 'runtime', set: true },
            {
              id: 'id',
              name: 'id',
              scope: 'runtime',
              set: false,
              error: 'the expression found no value',
            },
          ],
        }}
      />
    );
    expect(screen.getByLabelText('Set')).toBeInTheDocument();
    expect(screen.getByText(/found no value/)).toBeInTheDocument();
    expect(screen.queryByText(/secret-value/)).not.toBeInTheDocument();
  });

  it('says when there is no collection to save to, and nothing once the environment exists', () => {
    const { unmount } = render(
      <Harness
        initial={[
          { id: '1', name: 'a', expression: 'res.status', scope: 'collection', enabled: true },
        ]}
      />
    );
    open();
    expect(screen.getByRole('status')).toHaveTextContent(/not in a collection/);
    unmount();

    useEnvironmentStore.setState({
      environments: [{ id: 'e', name: 'Dev', variables: [] }],
      activeEnvironmentId: 'e',
    });
    render(
      <Harness
        initial={[
          { id: '1', name: 'a', expression: 'res.status', scope: 'environment', enabled: true },
          { id: '2', name: '', expression: '', scope: 'collection', enabled: false },
        ]}
      />
    );
    open();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('edits only the row that was touched', () => {
    const onRows = vi.fn();
    const first: ResponseVariable = {
      id: '1',
      name: 'a',
      expression: 'res.status',
      scope: 'runtime',
      enabled: true,
    };
    render(<Harness onRows={onRows} initial={[first, { ...first, id: '2', name: 'b' }]} />);
    open();
    fireEvent.change(screen.getByLabelText('Expression for b'), { target: { value: 'res.url' } });
    expect(onRows).toHaveBeenLastCalledWith([
      first,
      { ...first, id: '2', name: 'b', expression: 'res.url' },
    ]);
  });

  it('the Tests panel falls back to plain wording when there is no error text', () => {
    render(
      <ResponseTestsPanel
        result={{
          success: false,
          logs: [],
          errors: ['✗ is ok: Test failed'],
          variables: {},
          tests: [{ name: 'is ok', passed: false }],
          responseVariables: [{ id: 'x', name: 'x', scope: 'request', set: false }],
        }}
      />
    );
    expect(screen.getByText(/not set: no value/)).toBeInTheDocument();
    expect(screen.queryByText('✗ is ok: Test failed')).not.toBeInTheDocument();
  });
});
