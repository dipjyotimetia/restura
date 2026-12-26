import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { IconButton } from './ResponseToolbarButtons';

it('marks the active state and runs its action', () => {
  const onClick = vi.fn();
  render(
    <TooltipProvider>
      <IconButton icon={<span />} label="Search" active onClick={onClick} />
    </TooltipProvider>
  );
  const button = screen.getByRole('button', { name: 'Search' });
  expect(button.className).toContain('text-sp-accent');
  fireEvent.click(button);
  expect(onClick).toHaveBeenCalledOnce();
});
