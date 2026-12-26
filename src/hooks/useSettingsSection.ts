import { useCallback, useState } from 'react';
import type { SectionId } from '@/components/shared/SettingsDrawer';
import { useUrlChoice } from './useUrlChoice';

// A Record, so a new section without a link to it does not compile.
const SECTIONS: Record<SectionId, true> = {
  general: true,
  appearance: true,
  requests: true,
  proxy: true,
  certificates: true,
  security: true,
  secrets: true,
  ai: true,
  mcp: true,
  data: true,
  updates: true,
  shortcuts: true,
  about: true,
};
const CHOICES = ['', ...(Object.keys(SECTIONS) as SectionId[])] as const;

/** The open settings section, in the URL (`#/?settings=proxy`). No `settings` means closed. */
export function useSettingsSection(): {
  open: boolean;
  /** The section to show, still set while the drawer closes; null until first opened. */
  section: SectionId | null;
  openSettings: (section: SectionId) => void;
  closeSettings: () => void;
} {
  const [current, setCurrent] = useUrlChoice<SectionId | ''>('settings', CHOICES, '');
  const [shown, setShown] = useState<SectionId | null>(current || null);
  if (current && current !== shown) setShown(current);
  return {
    open: current !== '',
    section: current || shown,
    openSettings: setCurrent,
    closeSettings: useCallback(() => setCurrent(''), [setCurrent]),
  };
}
