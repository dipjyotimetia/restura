import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Tabs } from '@/components/ui/tabs';
import type { HistoryItem } from '@/types';
import type { HistoryFilter } from '../../lib/sidebarSearch';
import { SidebarHistoryPanel } from '../SidebarHistoryPanel';

const PRESENT: HistoryFilter[] = ['GET', 'POST', 'DELETE', 'grpc'];

function httpHistory(
  id: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH',
  status?: number,
  resolvedUrl?: string
): HistoryItem {
  return {
    id,
    request: {
      id: `request-${id}`,
      type: 'http',
      name: id,
      method,
      url: `https://template.test/${id}`,
      headers: [],
      params: [],
      body: { type: 'none' },
      auth: { type: 'none' },
    },
    ...(status === undefined
      ? {}
      : {
          response: {
            id: `response-${id}`,
            requestId: `request-${id}`,
            status,
            statusText: 'status',
            headers: {},
            body: '',
            size: 0,
            time: 1,
            timestamp: 0,
          },
        }),
    ...(resolvedUrl ? { resolvedUrl } : {}),
    timestamp: 0,
  };
}

describe('SidebarHistoryPanel', () => {
  it('keeps the method-filter contract in the extracted panel', () => {
    const onFilterChange = vi.fn();

    render(
      <Tabs defaultValue="history">
        <SidebarHistoryPanel
          filteredHistory={[]}
          favorites={[]}
          hasMoreHistory={false}
          filter="GET"
          presentFilters={PRESENT}
          searchQuery=""
          totalHistoryCount={35}
          onLoadHistoryItem={vi.fn()}
          onLoadMore={vi.fn()}
          onFilterChange={onFilterChange}
          onToggleFavorite={vi.fn()}
          onClearHistory={vi.fn()}
        />
      </Tabs>
    );

    expect(screen.getByText('No matching requests')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'GET' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'GET' }));
    fireEvent.click(screen.getByRole('button', { name: 'POST' }));
    fireEvent.click(screen.getByRole('button', { name: 'All' }));

    expect(onFilterChange).toHaveBeenNthCalledWith(1, 'GET');
    expect(onFilterChange).toHaveBeenNthCalledWith(2, 'POST');
    expect(onFilterChange).toHaveBeenNthCalledWith(3, 'all');
  });

  it('renders the unfiltered empty state without filter controls', () => {
    render(
      <Tabs defaultValue="history">
        <SidebarHistoryPanel
          filteredHistory={[]}
          favorites={[]}
          hasMoreHistory={false}
          filter="all"
          presentFilters={PRESENT}
          searchQuery=""
          totalHistoryCount={0}
          onLoadHistoryItem={vi.fn()}
          onLoadMore={vi.fn()}
          onFilterChange={vi.fn()}
          onToggleFavorite={vi.fn()}
        />
      </Tabs>
    );

    expect(screen.getByText('No history yet')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'GET' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
  });

  it('renders protocol/status variants and keeps row, favorite, filter, and pagination actions distinct', () => {
    const onLoadHistoryItem = vi.fn();
    const onLoadMore = vi.fn();
    const onFilterChange = vi.fn();
    const onToggleFavorite = vi.fn();
    const history: HistoryItem[] = [
      httpHistory('success', 'GET', 204, 'https://resolved.test/success'),
      httpHistory('redirect', 'POST', 302),
      httpHistory('failure', 'DELETE', 500),
      httpHistory('unreachable', 'PUT', 0),
      httpHistory('pending', 'PATCH'),
      {
        id: 'grpc',
        request: {
          id: 'request-grpc',
          type: 'grpc',
          name: 'grpc',
          methodType: 'unary',
          url: 'grpc://example.test',
          service: 'catalog.v1.Products',
          method: 'Get',
          metadata: [],
          message: '{}',
          auth: { type: 'none' },
        },
        response: {
          id: 'response-grpc',
          requestId: 'request-grpc',
          status: 0,
          statusText: 'OK',
          headers: {},
          body: '',
          size: 0,
          time: 1,
          timestamp: 0,
        },
        timestamp: 0,
      },
    ];

    render(
      <Tabs defaultValue="history">
        <SidebarHistoryPanel
          filteredHistory={history}
          favorites={['success']}
          hasMoreHistory
          filter="all"
          presentFilters={PRESENT}
          searchQuery=""
          totalHistoryCount={8}
          onLoadHistoryItem={onLoadHistoryItem}
          onLoadMore={onLoadMore}
          onFilterChange={onFilterChange}
          onToggleFavorite={onToggleFavorite}
        />
      </Tabs>
    );

    // The path first, then the host in the room that is left, with the full URL in the title.
    expect(screen.getByText('/success').nextElementSibling).toHaveTextContent('resolved.test');
    expect(screen.getByRole('button', { name: /^Open GET/ }).title).toMatch(
      /^https:\/\/resolved\.test\/success\n/
    );
    expect(screen.getByText('/redirect')).toBeInTheDocument();
    expect(screen.getByText('catalog.v1.Products')).toBeInTheDocument();
    expect(screen.getByText('204')).toBeInTheDocument();
    expect(screen.getByText('302')).toBeInTheDocument();
    expect(screen.getByText('500')).toBeInTheDocument();
    // No response at all is an error, but gRPC's status 0 means OK.
    expect(screen.getAllByText('Failed')).toHaveLength(1);
    expect(screen.getByText('200')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove from favorites' }));
    fireEvent.click(screen.getByRole('button', { name: /^Open .*template\.test\/redirect$/ }));
    fireEvent.click(screen.getByRole('button', { name: 'GET' }));
    fireEvent.click(screen.getByRole('button', { name: 'POST' }));
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));

    expect(onToggleFavorite).toHaveBeenCalledWith('success');
    expect(onLoadHistoryItem).toHaveBeenCalledWith('redirect');
    expect(onFilterChange).toHaveBeenNthCalledWith(1, 'GET');
    expect(onFilterChange).toHaveBeenNthCalledWith(2, 'POST');
    expect(onFilterChange).toHaveBeenNthCalledWith(3, 'all');
    expect(onLoadMore).toHaveBeenCalledOnce();
  });

  it('offers protocol filters, per-item delete, and a confirmed Clear history', () => {
    const onFilterChange = vi.fn();
    const onRemoveHistoryItem = vi.fn();
    const onClearHistory = vi.fn();
    render(
      <Tabs defaultValue="history">
        <SidebarHistoryPanel
          filteredHistory={[httpHistory('one', 'GET', 200)]}
          favorites={[]}
          hasMoreHistory={false}
          filter="all"
          presentFilters={PRESENT}
          searchQuery=""
          totalHistoryCount={2}
          onLoadHistoryItem={vi.fn()}
          onLoadMore={vi.fn()}
          onFilterChange={onFilterChange}
          onToggleFavorite={vi.fn()}
          onRemoveHistoryItem={onRemoveHistoryItem}
          onClearHistory={onClearHistory}
        />
      </Tabs>
    );

    fireEvent.click(screen.getByRole('button', { name: 'gRPC' }));
    expect(onFilterChange).toHaveBeenCalledWith('grpc');

    fireEvent.click(screen.getByRole('button', { name: 'Remove from history' }));
    expect(onRemoveHistoryItem).toHaveBeenCalledWith('one');

    fireEvent.click(screen.getByRole('button', { name: 'Clear history' }));
    expect(onClearHistory).not.toHaveBeenCalled();
    expect(screen.getByRole('alertdialog').textContent).toContain(
      "2 requests are deleted, favorites included. You can't undo this."
    );
    fireEvent.click(screen.getByRole('button', { name: 'Clear history' }));
    expect(onClearHistory).toHaveBeenCalledOnce();
  });

  it('shows no filter while history holds one kind of request, unless one is set', () => {
    const panel = (filter: HistoryFilter) => (
      <Tabs defaultValue="history">
        <SidebarHistoryPanel
          filteredHistory={[httpHistory('one', 'GET', 200)]}
          favorites={[]}
          hasMoreHistory={false}
          filter={filter}
          presentFilters={['GET']}
          searchQuery=""
          totalHistoryCount={1}
          onLoadHistoryItem={vi.fn()}
          onLoadMore={vi.fn()}
          onFilterChange={vi.fn()}
          onToggleFavorite={vi.fn()}
        />
      </Tabs>
    );
    const { rerender } = render(panel('all'));
    expect(screen.queryByRole('button', { name: 'GET' })).not.toBeInTheDocument();

    // Set by a shared link: it can be switched off again.
    rerender(panel('mqtt'));
    expect(screen.getByRole('button', { name: 'MQTT' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'All' })).toBeInTheDocument();
  });
});
