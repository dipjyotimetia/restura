'use client';

import { useEffect, useRef, useState } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { isElectron, openExternalUrl } from '@/lib/shared/platform';
import { cn } from '@/lib/shared/utils';

/** Where the desktop app is downloaded from (badges, palette, settings). */
export const DESKTOP_RELEASES_URL = 'https://github.com/dipjyotimetia/restura/releases/latest';

const DEFAULT_TITLE = 'The browser does not allow this. The desktop app does.';

/** Why a protocol only runs in the desktop app. */
export const DESKTOP_ONLY_ACTION_TITLE =
  'Needs the desktop app. A browser cannot open a raw TCP connection.';

/** Disabled look for an `aria-disabled` (still focusable) control. */
export const ARIA_DISABLED_CLASSES = 'aria-disabled:cursor-not-allowed aria-disabled:opacity-50';

const TAG_CLASSES =
  'inline-flex shrink-0 items-center rounded-sp-chip bg-sp-surface-lo px-1.5 py-0.5 text-sp-11 font-medium text-sp-muted';

/** The words alone, for inside a button or menu row that already explains itself. */
export function DesktopOnlyTag({ className }: { className?: string }) {
  return <span className={cn(TAG_CLASSES, className)}>Desktop only</span>;
}

export function DesktopAppLink({ className }: { className?: string }) {
  return (
    <a
      href={DESKTOP_RELEASES_URL}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(event) => {
        event.preventDefault();
        void openExternalUrl(DESKTOP_RELEASES_URL);
      }}
      className={cn(
        'rounded-sp-chip text-sp-accent hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent',
        className
      )}
    >
      Download desktop app
    </a>
  );
}

interface DesktopOnlyBadgeProps {
  /** Why the browser can't do this. */
  title?: string;
  className?: string;
}

/** Long enough to move the pointer from the badge to the link in its popover. */
const HOVER_CLOSE_MS = 150;

/**
 * "Desktop only" beside a control whose capability the web build lacks. Hover,
 * click or Enter opens the reason with a download link. Renders nothing inside
 * Electron: desktop users don't need the hint.
 */
export function DesktopOnlyBadge({ title = DEFAULT_TITLE, className }: DesktopOnlyBadgeProps) {
  const [open, setOpen] = useState(false);
  // Opened by the pointer alone, it must not take the focus or give it "back".
  const byHover = useRef(false);
  const closing = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(closing.current), []);
  if (isElectron()) return null;

  const hover = {
    onPointerEnter: (event: React.PointerEvent) => {
      if (event.pointerType === 'touch') return;
      clearTimeout(closing.current);
      if (open) return;
      byHover.current = true;
      setOpen(true);
    },
    onPointerLeave: () => {
      if (!byHover.current) return;
      closing.current = setTimeout(() => setOpen(false), HOVER_CLOSE_MS);
    },
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Desktop only feature"
          aria-description={title}
          {...hover}
          onClick={(event) => {
            // The hover already opened it: a click keeps it open instead of toggling it shut.
            event.preventDefault();
            byHover.current = false;
            setOpen(true);
          }}
          className={cn(
            TAG_CLASSES,
            'ml-2 hover:text-sp-text focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent',
            className
          )}
        >
          Desktop only
        </button>
      </PopoverTrigger>
      <PopoverContent
        aria-label="Desktop only feature"
        className="w-auto max-w-72 space-y-2 px-3 py-2 text-sp-12 leading-relaxed text-sp-text"
        {...hover}
        onOpenAutoFocus={(event) => {
          if (byHover.current) event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          if (byHover.current) event.preventDefault();
        }}
      >
        <p>{title}</p>
        <DesktopAppLink />
      </PopoverContent>
    </Popover>
  );
}
