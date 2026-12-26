import { useCallback, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { CookieManagerHost } from '@/features/http/components/CookieManager/CookieManagerHost';
import { useKeybindings } from '@/hooks/useKeybindings';
import { usePaletteShortcut } from '@/hooks/usePaletteShortcut';
import { useSettingsSection } from '@/hooks/useSettingsSection';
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
  const { open, section, openSettings, closeSettings } = useSettingsSection();
  const inWorkspace = useCallback(
    (command: string) => {
      if (isModalOpen()) return;
      deferCommand(command);
      void navigate('/');
    },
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

  return (
    <>
      {section && (
        <SettingsDrawer
          open={open}
          onOpenChange={(next) => {
            if (!next) closeSettings();
          }}
          initialSection={section}
          onSectionChange={openSettings}
        />
      )}
      <CookieManagerHost />
    </>
  );
}
