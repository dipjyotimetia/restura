import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ScrollArea } from '../scroll-area';

const viewport = (container: HTMLElement) =>
  container.querySelector('[data-radix-scroll-area-viewport]') as HTMLElement;

describe('ScrollArea', () => {
  it('holds the content to the area width only when asked to', () => {
    const { container, rerender } = render(<ScrollArea>content</ScrollArea>);
    expect(viewport(container).className).not.toContain('!block');
    rerender(<ScrollArea fitWidth>content</ScrollArea>);
    expect(viewport(container).className).toContain('[&>div]:!block');
  });
});
