import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MotionProvider } from '@/components/ui/motion';
import { SidebarPanel } from '../SidebarPanel';

function panel(props: { overlay: boolean; hidden: boolean }) {
  return (
    <MotionProvider>
      <SidebarPanel {...props} width={268} resizing={false}>
        <p>Collections</p>
      </SidebarPanel>
    </MotionProvider>
  );
}
const frame = () => screen.getByText('Collections').parentElement as HTMLElement;

describe('SidebarPanel', () => {
  it('shows its content at once when a widened window turns the closed overlay into a column', async () => {
    const { rerender } = render(panel({ overlay: true, hidden: true }));
    expect(frame()).toHaveClass('invisible');
    expect(frame()).toHaveAttribute('inert');

    rerender(panel({ overlay: false, hidden: false }));
    expect(frame()).not.toHaveClass('invisible');
    expect(frame()).not.toHaveAttribute('inert');
    // Nothing fades: an opacity left behind by a stalled animation hid the column.
    expect(frame().style.opacity).toBe('');
    await waitFor(() => expect(frame().style.width).toBe('268px'));
    expect(frame().style.opacity).toBe('');
  });

  it('collapses the column to nothing and takes it out of the tab order', async () => {
    const { rerender } = render(panel({ overlay: false, hidden: false }));
    await waitFor(() => expect(frame().style.width).toBe('268px'));
    rerender(panel({ overlay: false, hidden: true }));
    await waitFor(() => expect(frame().style.width).toBe('0px'));
    expect(frame()).toHaveAttribute('inert');
    expect(frame()).toHaveAttribute('aria-hidden', 'true');
  });
});
