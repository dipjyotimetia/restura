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
      onHide={vi.fn()}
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
    expect(screen.getByText('No tools match.')).toBeInTheDocument();
  });

  it('keeps the filter field while it has text, also when the list gets short', () => {
    const { showTools } = renderPanel(
      [],
      Array.from({ length: 10 }, (_, i) => ({ name: `tool-${i}` }))
    );
    const filter = () => screen.queryByRole('searchbox', { name: 'Filter tools' });
    fireEvent.change(filter() as HTMLElement, { target: { value: 'tool-7' } });
    showTools([]);
    expect(screen.getByText('No tools match.')).toBeInTheDocument();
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
  function renderEmpty(tab: 'tools' | 'resources' | 'prompts', connected: boolean) {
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
        onHide={vi.fn()}
        tab={tab}
        onTabChange={vi.fn()}
        connected={connected}
      />
    );
  }

  it.each([
    ['tools', 'Connect to a server to list its tools.', 'This server has no tools.'],
    ['resources', 'Connect to a server to list its resources.', 'This server has no resources.'],
    ['prompts', 'Connect to a server to list its prompts.', 'This server has no prompts.'],
  ] as const)('%s: hint depends on connection status', (tab, disconnected, connected) => {
    const { unmount } = renderEmpty(tab, false);
    expect(screen.getByText(disconnected)).toBeInTheDocument();
    unmount();
    renderEmpty(tab, true);
    expect(screen.getByText(connected)).toBeInTheDocument();
  });
});
