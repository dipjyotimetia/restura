import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CompletionBadge } from '../CompletionBadge';

describe('CompletionBadge', () => {
  it('renders nothing for a normal end', () => {
    const { container } = render(<CompletionBadge stopReason="end" />);
    expect(container).toBeEmptyDOMElement();
    expect(render(<CompletionBadge />).container).toBeEmptyDOMElement();
  });

  it.each([
    ['max_tokens', 'Cut off'],
    ['refusal', 'Refused'],
    ['content_filter', 'Filtered'],
  ] as const)('labels a %s stop', (stopReason, label) => {
    render(<CompletionBadge stopReason={stopReason} />);
    expect(screen.getByText(label)).toBeInTheDocument();
  });
});
