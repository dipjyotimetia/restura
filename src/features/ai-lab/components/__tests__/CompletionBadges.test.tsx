import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CompletionBadges } from '../CompletionBadges';

describe('CompletionBadges', () => {
  it('renders nothing for a normal end with no cache hit', () => {
    const { container } = render(<CompletionBadges stopReason="end" cacheReadTokens={0} />);
    expect(container).toBeEmptyDOMElement();
    expect(render(<CompletionBadges />).container).toBeEmptyDOMElement();
  });

  it.each([
    ['max_tokens', 'Cut off'],
    ['refusal', 'Refused'],
    ['content_filter', 'Filtered'],
  ] as const)('labels a %s stop', (stopReason, label) => {
    render(<CompletionBadges stopReason={stopReason} />);
    expect(screen.getByText(label)).toBeInTheDocument();
  });

  it.each([
    [12, '12 cached'],
    [1_500, '1.5K cached'],
    [2_000_000, '2M cached'],
  ])('formats %d cached tokens', (tokens, text) => {
    render(<CompletionBadges cacheReadTokens={tokens} className="x" />);
    expect(screen.getByText(text)).toBeInTheDocument();
  });
});
