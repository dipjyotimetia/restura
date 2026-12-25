import { useEffect, useEffectEvent } from 'react';
import { matchesModLetter } from './useKeybindings';

/** Cmd+K on macOS (Ctrl+K is kill-line there), Ctrl/Cmd+K elsewhere, from anywhere. */
export function usePaletteShortcut(onPress: () => void): void {
  const press = useEffectEvent(onPress);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matchesModLetter(event, 'k')) return;
      event.preventDefault();
      // Else a code editor waits for the second key of a chord.
      event.stopPropagation();
      press();
    };
    // Capture: a focused code editor would take the key first.
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, []);
}
