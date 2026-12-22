import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Tabs, TabsList, TabsTrigger } from '../tabs';
import { Tooltip, TooltipProvider, TooltipTrigger } from '../tooltip';

describe('TabsTrigger', () => {
  it('styles the active tab from aria-selected, which a tooltip wrapper cannot overwrite', () => {
    render(
      <TooltipProvider>
        <Tabs value="a">
          <TabsList>
            <Tooltip>
              <TooltipTrigger asChild>
                <TabsTrigger value="a">A</TabsTrigger>
              </TooltipTrigger>
            </Tooltip>
          </TabsList>
        </Tabs>
      </TooltipProvider>
    );
    const tab = screen.getByRole('tab', { name: 'A' });
    expect(tab).toHaveAttribute('data-state', 'closed');
    expect(tab).toHaveAttribute('aria-selected', 'true');
    expect(tab.className).toContain('aria-selected:after:bg-sp-accent');
    expect(tab.className).not.toContain('data-[state=active]');
  });
});
