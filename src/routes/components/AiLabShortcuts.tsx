import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { SectionId } from '@/components/shared/SettingsDrawer';
import { useKeybindings } from '@/hooks/useKeybindings';
import { usePaletteShortcut } from '@/hooks/usePaletteShortcut';
import { deferCommand } from '@/lib/shared/deferredCommand';
import { LazyDialogFallback, lazyComponent } from '@/lib/shared/lazyComponent';
import { isModalOpen } from '@/lib/shared/modal';
import { onMenuEvent } from '@/lib/shared/platform';

const SettingsDrawer = lazyComponent(
  () => import('@/components/shared/SettingsDrawer'),
  <LazyDialogFallback label="Loading settings…" />
);

/** Commands of the request workspace; it runs them once it is shown. */
const WORKSPACE_COMMANDS = ['menu:new-request', 'menu:reopen-tab', 'menu:import', 'menu:export'];

/**
 * App shortcuts and menu items while the AI Lab is open. Settings open on top
 * of it; what needs the request workspace goes there first.
 */
export function AiLabShortcuts() {
  const navigate = useNavigate();
  const [section, setSection] = useState<SectionId | null>(null);
  const [open, setOpen] = useState(false);

  const { openSettings, inWorkspace } = useMemo(
    () => ({
      openSettings: (next: SectionId) => {
        setSection(next);
        setOpen(true);
      },
      inWorkspace: (command: string) => {
        if (isModalOpen()) return;
        deferCommand(command);
        void navigate('/');
      },
    }),
    [navigate]
  );

  usePaletteShortcut(() => inWorkspace('palette'));
  useKeybindings([
    { combo: 'mod+,', allowInInput: true, handler: () => openSettings('general') },
    { combo: 'mod+/', allowInInput: true, handler: () => openSettings('shortcuts') },
  ]);

  useEffect(() => {
    const off = [
      onMenuEvent('menu:settings', () => openSettings('general')),
      ...WORKSPACE_COMMANDS.map((command) => onMenuEvent(command, () => inWorkspace(command))),
    ];
    return () => {
      for (const stop of off) stop();
    };
  }, [openSettings, inWorkspace]);

  if (!section) return null;
  return <SettingsDrawer open={open} onOpenChange={setOpen} initialSection={section} />;
}
