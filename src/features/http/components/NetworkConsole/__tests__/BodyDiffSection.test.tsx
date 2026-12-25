import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { diffBodies } from '@/lib/shared/bodyDiff';
import { BodyDiffSection } from '../BodyDiffSection';

const show = (left: string, right: string) =>
  render(<BodyDiffSection title="Response body" diff={diffBodies(left, right)} />);
const lines = (count: number, word = 'line') =>
  Array.from({ length: count }, (_, i) => `${word} ${i}`);

describe('BodyDiffSection', () => {
  it('says when nothing differs', () => {
    show('a\nb', 'a\nb');
    expect(screen.getByText('No differences.')).toBeInTheDocument();
  });

  it('shows a change with a few lines around it and folds the rest', () => {
    const before = lines(100);
    const { container } = show(before.join('\n'), before.with(50, 'new').join('\n'));
    expect(screen.getByText('47 unchanged lines')).toBeInTheDocument();
    expect(screen.getByText('46 unchanged lines')).toBeInTheDocument();
    expect(container.querySelectorAll('.font-mono > div')).toHaveLength(10);
  });

  it('keeps a run that is hardly longer than the lines around the changes', () => {
    const before = lines(10);
    show(before.join('\n'), before.with(1, 'x').with(9, 'y').join('\n'));
    expect(screen.queryByText(/unchanged lines/)).toBeNull();
  });

  it('says that only the kept part is compared', () => {
    const kept = `${'a'.repeat(64 * 1024)}…[truncated 9 chars]`;
    show(kept, 'a'.repeat(64 * 1024 + 9));
    expect(screen.getByText(/Only the first 64 KB are compared/)).toBeInTheDocument();
    expect(screen.getByText('No differences.')).toBeInTheDocument();
  });

  it('says when it gave up, and draws no more rows than a window can hold', () => {
    show(lines(1500, 'old').join('\n'), lines(1500, 'new').join('\n'));
    expect(screen.getByText(/Too much changed to line the two up/)).toBeInTheDocument();
    expect(screen.getByText('1,000 more lines are not shown.')).toBeInTheDocument();
  });
});
