import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { parseJsonLossless } from '@/lib/shared/losslessJson';
import { JsonPathQuery } from '../JsonPathQuery';
import JsonTree from '../JsonTree';

const body = '{"id":12345678901234567890,"tags":["a","b"]}';

describe('JsonPathQuery', () => {
  it('says an unfinished path is incomplete instead of counting a match', async () => {
    const user = userEvent.setup();
    render(<JsonPathQuery body={body} onClose={vi.fn()} />);
    await user.type(screen.getByRole('textbox', { name: 'JSONPath expression' }), '[[');
    expect(screen.getByText('Incomplete path: missing a closing ]')).toBeInTheDocument();
    expect(screen.queryByText(/1 match/)).toBeNull();
  });

  it('shows large integers as they were sent', async () => {
    const user = userEvent.setup();
    const { container } = render(<JsonPathQuery body={body} onClose={vi.fn()} />);
    expect(container.querySelector('pre')).toHaveTextContent('"id": 12345678901234567890');
    await user.type(screen.getByRole('textbox', { name: 'JSONPath expression' }), '.id');
    expect(container.querySelector('pre')?.textContent).toBe('12345678901234567890');
  });
});

describe('JsonTree', () => {
  it('shows large integers as they were sent', () => {
    render(<JsonTree value={parseJsonLossless(body)} />);
    expect(screen.getByText('12345678901234567890')).toBeInTheDocument();
  });
});
