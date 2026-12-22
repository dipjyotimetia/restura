import {
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Button, type ButtonProps } from '@/components/ui/button';
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

/**
 * Menus for tree rows that mount on first use.
 *
 * Every mounted Radix menu root listens for `keydown` on the document and adds
 * two more document listeners per key press, even while closed. With two menus
 * per row that made each keystroke anywhere in the app cost O(rows^2). Here a
 * row pays nothing until its menu is first opened. The opening gesture is then
 * replayed on the real Radix trigger, so positioning, focus and keyboard
 * behaviour stay Radix's own.
 */

/** Same delay as Radix's own touch long-press. */
const LONG_PRESS_MS = 700;

interface OpenGesture {
  x: number;
  y: number;
  keyboard: boolean;
}

const TOUCH_ROW_STYLE: CSSProperties = { WebkitTouchCallout: 'none' };

/**
 * Right-click / long-press menu for a row. Spread `rowProps` on the row and
 * render `menu` beside it, never around it: wrapping the row on first open
 * would remount it and drop its focus.
 */
export function useLazyContextMenu(renderItems: () => ReactNode) {
  const [gesture, setGesture] = useState<OpenGesture | null>(null);
  const triggerRef = useRef<HTMLSpanElement>(null);
  const longPressRef = useRef(0);
  const clearLongPress = () => window.clearTimeout(longPressRef.current);

  useEffect(() => () => window.clearTimeout(longPressRef.current), []);

  useEffect(() => {
    const trigger = triggerRef.current;
    if (!gesture || !trigger) return;
    // Radix highlights the first item only after a key press it saw itself.
    if (gesture.keyboard) {
      trigger.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ContextMenu' }));
    }
    trigger.dispatchEvent(
      new window.MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: gesture.x,
        clientY: gesture.y,
      })
    );
  }, [gesture]);

  const onTouch = (handler: (e: PointerEvent) => void) => (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') handler(e);
  };

  const rowProps = {
    onContextMenu: (e: MouseEvent) => {
      clearLongPress();
      e.preventDefault();
      const { pointerType } = e.nativeEvent as globalThis.PointerEvent;
      setGesture({
        x: e.clientX,
        y: e.clientY,
        keyboard: !pointerType && e.button !== 2 && !e.ctrlKey,
      });
    },
    onPointerDown: onTouch(({ clientX: x, clientY: y }) => {
      clearLongPress();
      longPressRef.current = window.setTimeout(
        () => setGesture({ x, y, keyboard: false }),
        LONG_PRESS_MS
      );
    }),
    onPointerMove: onTouch(clearLongPress),
    onPointerCancel: onTouch(clearLongPress),
    onPointerUp: onTouch(clearLongPress),
  };

  const menu = gesture && (
    <ContextMenu>
      <ContextMenuTrigger ref={triggerRef} hidden />
      <ContextMenuContent>{renderItems()}</ContextMenuContent>
    </ContextMenu>
  );

  return { rowProps, rowStyle: TOUCH_ROW_STYLE, menu };
}

/** Icon button whose dropdown menu mounts when the button is first used. */
export function LazyDropdownButton({
  renderItems,
  ...buttonProps
}: ButtonProps & { renderItems: () => ReactNode }) {
  const [openingEvent, setOpeningEvent] = useState<Event | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (openingEvent) triggerRef.current?.dispatchEvent(openingEvent);
  }, [openingEvent]);

  if (!openingEvent) {
    return (
      <Button
        {...buttonProps}
        aria-haspopup="menu"
        aria-expanded={false}
        data-state="closed"
        onPointerDown={(e: PointerEvent) => {
          if (e.button !== 0 || e.ctrlKey) return;
          e.preventDefault();
          setOpeningEvent(
            new window.PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })
          );
        }}
        onKeyDown={(e: KeyboardEvent) => {
          if (!['Enter', ' ', 'ArrowDown'].includes(e.key)) return;
          e.preventDefault();
          setOpeningEvent(
            new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: e.key })
          );
        }}
      />
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button ref={triggerRef} {...buttonProps} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">{renderItems()}</DropdownMenuContent>
    </DropdownMenu>
  );
}
