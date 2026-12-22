/**
 * Ref callback for the active tab: keeps its whole chip (the × too) in view in a
 * scrolling strip, also when its title grows or the strip narrows. Module-level,
 * so React re-attaches it only when another tab becomes active; a tab the user
 * scrolled away from stays put until then.
 */
export function keepChipInView(tab: HTMLElement | null): (() => void) | undefined {
  const chip = tab?.parentElement;
  if (!chip) return undefined;
  // Optional call: jsdom lacks scrollIntoView. `nearest` never moves a visible chip.
  const show = () => chip.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  show();
  let ro: ResizeObserver;
  try {
    ro = new ResizeObserver(show);
  } catch {
    return undefined; // jsdom stubs ResizeObserver with a non-constructible mock
  }
  ro.observe(chip);
  if (chip.parentElement) ro.observe(chip.parentElement);
  return () => ro.disconnect();
}
