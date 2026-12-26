import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { McpDiscoveryPanel } from '@/features/mcp/components/McpDiscoveryPanel';

type PanelProps = React.ComponentProps<typeof McpDiscoveryPanel>;

function renderPanel(log: PanelProps['log'] = [], moreTools: PanelProps['tools'] = []) {
  const panel = (more: PanelProps['tools']) => (
    <McpDiscoveryPanel
      tools={[
        {
          name: 'rm_rf',
          title: 'Remove everything',
          annotations: { destructiveHint: true, openWorldHint: true },
        },
        { name: 'peek', annotations: { readOnlyHint: true } },
        { name: 'plain' },
        { name: 'quiet', annotations: { idempotentHint: false } },
        ...more,
      ]}
      resources={[]}
      prompts={[]}
      log={log}
      selectedToolName={null}
      selectedPromptName={null}
      onToolSelect={vi.fn()}
      onPromptSelect={vi.fn()}
      onReadResource={vi.fn()}
      onClearLog={vi.fn()}
      tab={log.length > 0 ? 'log' : 'tools'}
      onTabChange={vi.fn()}
    />
  );
  const { rerender } = render(panel(moreTools));
  return { showTools: (more: PanelProps['tools']) => rerender(panel(more)) };
}

describe('McpDiscoveryPanel (#880, #868)', () => {
  it('shows display titles (with the programmatic name) and marks destructive tools', () => {
    renderPanel();
    expect(screen.getByText('Remove everything')).toBeInTheDocument();
    expect(screen.getByText('rm_rf')).toBeInTheDocument();
    expect(screen.getByText('Destructive')).toBeInTheDocument();
    // The other hints are in the tool's own form.
    expect(screen.queryByText('Read-only')).toBeNull();
    expect(screen.getAllByText('plain')).toHaveLength(1);
  });

  it('filters a long tool list by name, title or description', () => {
    renderPanel(
      [],
      Array.from({ length: 10 }, (_, i) => ({ name: `tool-${i}`, description: `Step ${i}` }))
    );
    const filter = screen.getByRole('searchbox', { name: 'Filter tools' });
    fireEvent.change(filter, { target: { value: 'step 7' } });
    expect(screen.getByText('tool-7')).toBeInTheDocument();
    expect(screen.queryByText('plain')).toBeNull();
    fireEvent.change(filter, { target: { value: 'EVERYTHING' } });
    expect(screen.getByText('rm_rf')).toBeInTheDocument();
    fireEvent.change(filter, { target: { value: 'nope' } });
    expect(screen.getByText('No tools match')).toBeInTheDocument();
  });

  it('keeps the filter field while it has text, also when the list gets short', () => {
    const { showTools } = renderPanel(
      [],
      Array.from({ length: 10 }, (_, i) => ({ name: `tool-${i}` }))
    );
    const filter = () => screen.queryByRole('searchbox', { name: 'Filter tools' });
    fireEvent.change(filter() as HTMLElement, { target: { value: 'tool-7' } });
    showTools([]);
    expect(screen.getByText('No tools match')).toBeInTheDocument();
    fireEvent.change(filter() as HTMLElement, { target: { value: '' } });
    expect(screen.getByText('plain')).toBeInTheDocument();
    expect(filter()).toBeNull();
  });

  it('marks tool errors in the call log distinctly from protocol errors', () => {
    renderPanel([
      {
        id: '1',
        method: 'tools/call:a',
        result: { isError: true },
        durationMs: 1,
        timestamp: 1,
      },
      { id: '2', method: 'tools/call:b', error: 'boom', durationMs: 1, timestamp: 2 },
      { id: '3', method: 'tools/call:c', result: {}, durationMs: 1, timestamp: 3 },
    ]);
    const row = (method: string) => screen.getByText(method).parentElement?.parentElement;
    expect(row('tools/call:a')).toHaveTextContent('Tool error');
    expect(row('tools/call:b')).toHaveTextContent('Failed');
    expect(row('tools/call:c')).not.toHaveTextContent(/error|failed/i);
  });
});

describe('McpDiscoveryPanel empty states (M11)', () => {
  function renderEmpty(props: Partial<PanelProps>) {
    return render(
      <McpDiscoveryPanel
        tools={[]}
        resources={[]}
        prompts={[]}
        log={[]}
        selectedToolName={null}
        selectedPromptName={null}
        onToolSelect={vi.fn()}
        onPromptSelect={vi.fn()}
        onReadResource={vi.fn()}
        onClearLog={vi.fn()}
        tab="tools"
        onTabChange={vi.fn()}
        {...props}
      >
        <p>The form</p>
      </McpDiscoveryPanel>
    );
  }
  const list = () => screen.queryByRole('region', { name: 'Server list' });

  it.each([
    ['tools', 'This server has no tools'],
    ['resources', 'This server has no resources'],
    ['prompts', 'This server has no prompts'],
  ] as const)('%s: only a connected server has an empty list', (tab, hint) => {
    const { unmount } = renderEmpty({ tab, connected: false });
    expect(list()).toBeNull();
    expect(screen.getByText('The form')).toBeInTheDocument();
    unmount();
    renderEmpty({ tab, connected: true });
    expect(list()).toHaveTextContent(hint);
  });

  it('marks the open tab, and hides the list for room until a tab is chosen again', () => {
    const onListOpenChange = vi.fn();
    const { unmount } = renderEmpty({ connected: true, onListOpenChange });
    expect(screen.getByRole('tab', { name: 'Tools' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Hide list' }));
    expect(onListOpenChange).toHaveBeenLastCalledWith(false);
    unmount();
    renderEmpty({ connected: true, listOpen: false, onListOpenChange });
    expect(list()).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Prompts' }));
    expect(onListOpenChange).toHaveBeenLastCalledWith(true);
  });
});
