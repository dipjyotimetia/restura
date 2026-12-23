import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { HttpRequest } from '@/types';
import { GraphQLScriptsTab } from '../GraphQLScriptsTab';

const base: HttpRequest = {
  id: 'r',
  name: 'R',
  type: 'http',
  method: 'POST',
  url: 'https://example.test/graphql',
  headers: [],
  params: [],
  body: { type: 'graphql', raw: '{ me }' },
  auth: { type: 'none' },
};

describe('GraphQLScriptsTab', () => {
  it('adds a response variable to a request that has no scripts yet', () => {
    const onChange = vi.fn();
    render(<GraphQLScriptsTab request={base} onChange={onChange} />);
    fireEvent.click(screen.getByRole('radio', { name: /Response variables/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Add variable' }));
    expect(onChange).toHaveBeenCalledWith({
      responseVariables: [expect.objectContaining({ scope: 'runtime', enabled: true })],
    });
  });

  it('marks the parts a saved request already uses', () => {
    render(
      <GraphQLScriptsTab
        request={{
          ...base,
          preRequestScript: 'a()',
          testScript: 'b()',
          responseVariables: [
            { id: '1', name: 'me', expression: 'res.body.me', scope: 'runtime', enabled: true },
          ],
        }}
        onChange={vi.fn()}
      />
    );
    expect(screen.getByRole('img', { name: 'has variables' })).toBeInTheDocument();
  });
});
