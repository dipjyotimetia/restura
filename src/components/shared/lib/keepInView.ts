/** The strip's own padding, and the slack for `scrollLeft` and `clientWidth`, which round where a rect does not. */
const EDGE = 1;
/** Width of the right fade in `.sp-scroll-fade`, there while more chips follow. */
const FADE = 28;

/** Where the chips of a strip sit in its scrolled content, in px from its start. */
interface StripBox {
  chips: { start: number; end: number }[];
  /** Width of the visible part. */
  view: number;
}

/** The leftmost chip that still leaves `end` in view: with it at the left edge nothing is cut there. */
function firstWith({ chips, view }: StripBox, end: number): number | undefined {
  return chips.find((chip) => chip.start < end && end - chip.start <= view)?.start;
}

/** Room to leave after the last chip, so that the end of the strip also starts on a whole chip. */
export function endRoom(box: StripBox): number {
  const end = box.chips.at(-1)?.end ?? 0;
  // Without the slack, a strip that shows all its chips asks for room, grows by it,
  // drops it and shrinks again, over and over.
  if (end <= box.view + EDGE) return 0;
  const first = firstWith(box, end);
  return first === undefined ? 0 : first + box.view - end;
}

/** The scroll position that shows all of a chip, clear of the fade, with a whole chip at the left edge. */
export function scrollTo(box: StripBox, index: number, from: number): number {
  const chip = box.chips[index];
  if (!chip) return from;
  const end = index === box.chips.length - 1 ? chip.end : chip.end + FADE;
  if (chip.start < from - EDGE) return chip.start;
  if (end <= from + box.view + EDGE) return from;
  return Math.min(firstWith(box, end) ?? chip.start, chip.start);
}

function measure(strip: HTMLElement): StripBox {
  const origin = strip.getBoundingClientRect().left - strip.scrollLeft + EDGE;
  return {
    chips: Array.from(strip.children, (chip) => {
      const { left, right } = chip.getBoundingClientRect();
      return { start: left - origin, end: right - origin };
    }),
    view: strip.clientWidth - 2 * EDGE,
  };
}

/** Whether the strip's left edge cuts through a chip, as after scrolling by hand. */
export function cutsLeft(strip: HTMLElement): boolean {
  const { left } = strip.getBoundingClientRect();
  return Array.from(strip.children).some((chip) => {
    const box = chip.getBoundingClientRect();
    return box.left < left - EDGE && box.right > left + EDGE;
  });
}

/**
 * Ref callback for the active tab: keeps its whole chip (the × too) in view in a
 * scrolling strip, also when its title grows or the strip narrows, and starts
 * the strip on a whole chip. Module-level, so React re-attaches it only when
 * another tab becomes active; a tab the user scrolled away from stays put until
 * then.
 */
export function keepChipInView(tab: HTMLElement | null): (() => void) | undefined {
  const chip = tab?.parentElement;
  const strip = chip?.parentElement;
  if (!chip || !strip) return undefined;
  const leaveRoom = () => {
    const box = measure(strip);
    strip.style.setProperty('--strip-end', `${endRoom(box)}px`);
    return box;
  };
  const show = () => {
    const box = leaveRoom();
    const from = strip.scrollLeft;
    const to = scrollTo(box, Array.from(strip.children).indexOf(chip), from);
    if (to !== from) strip.scrollLeft = to;
  };
  show();
  // Another tab opened or closed: the end moved, the active one need not show.
  const mo = new MutationObserver(leaveRoom);
  mo.observe(strip, { childList: true });
  let ro: ResizeObserver | undefined;
  try {
    ro = new ResizeObserver(show);
    ro.observe(chip);
    ro.observe(strip);
  } catch {
    ro = undefined; // jsdom stubs ResizeObserver with a non-constructible mock
  }
  return () => {
    mo.disconnect();
    ro?.disconnect();
  };
}
