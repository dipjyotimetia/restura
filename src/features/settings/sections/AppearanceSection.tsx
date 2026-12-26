import { useTheme } from 'next-themes';
import { Segmented, ToggleField } from '@/components/ui/spatial';
import { cn } from '@/lib/shared/utils';
import { withViewTransition } from '@/lib/shared/viewTransition';
import { useSettingsStore } from '@/store/useSettingsStore';
import { SPATIAL_ACCENT_PRESETS, type SpatialAccent, type UiDensity } from '@/types';
import { FieldGroup, FieldRow, SectionHeader } from '../components/SettingsSectionPrimitives';

const ACCENT_NAMES: Record<SpatialAccent, string> = {
  '#2e91ff': 'blue',
  '#7c5cff': 'violet',
  '#22c55e': 'green',
  '#f59e0b': 'amber',
  '#ef4444': 'red',
  '#06b6d4': 'cyan',
};

export function AppearanceSection() {
  const accent = useSettingsStore((s) => s.settings.accent ?? '#2e91ff');
  const followProtocol = useSettingsStore((s) => s.settings.accentFollowsProtocol ?? false);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const density = useSettingsStore((s) => s.settings.density ?? 'comfortable');
  const { theme, setTheme } = useTheme();
  const currentTheme = (theme ?? 'system') as 'light' | 'dark' | 'system';

  return (
    <>
      <SectionHeader title="Appearance" />
      <FieldGroup>
        <FieldRow
          label="Theme"
          control={
            <Segmented<'light' | 'dark' | 'system'>
              value={currentTheme}
              onChange={(value) =>
                withViewTransition(() => {
                  setTheme(value);
                  updateSettings({ theme: value });
                })
              }
              options={[
                { value: 'light', label: 'Light' },
                { value: 'dark', label: 'Dark' },
                { value: 'system', label: 'System' },
              ]}
              ariaLabel="Theme"
            />
          }
        />
        <FieldRow
          label="Density"
          control={
            <Segmented<UiDensity>
              value={density}
              onChange={(value) => updateSettings({ density: value })}
              options={[
                { value: 'comfortable', label: 'Comfortable' },
                { value: 'compact', label: 'Compact' },
              ]}
              ariaLabel="Density"
            />
          }
        />
        <FieldRow
          label="Accent color"
          control={
            // As tall as the Theme and Density controls above it.
            <div className="flex h-8.5 items-center gap-3">
              {SPATIAL_ACCENT_PRESETS.map((preset) => {
                const isActive = preset === accent;
                return (
                  <button
                    key={preset}
                    type="button"
                    aria-label={`Accent ${ACCENT_NAMES[preset]}`}
                    aria-pressed={isActive}
                    onClick={() => updateSettings({ accent: preset })}
                    className={cn(
                      'relative inline-flex size-5 shrink-0 rounded-full',
                      'focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent focus-visible:ring-offset-2 focus-visible:ring-offset-sp-surface'
                    )}
                    style={{
                      background: preset,
                      // Selected: a 2px ring in the swatch colour, offset by the panel.
                      boxShadow: isActive
                        ? `0 0 0 2px var(--sp-solid), 0 0 0 4px ${preset}`
                        : 'inset 0 0 0 1px var(--sp-line)',
                    }}
                  />
                );
              })}
            </div>
          }
        />
        <FieldRow
          label="Match accent to protocol"
          help="Uses the protocol color of the active tab, and the accent color where there is none."
          control={
            <ToggleField
              checked={followProtocol}
              onChange={(value) => updateSettings({ accentFollowsProtocol: value })}
              ariaLabel="Match accent to protocol"
            />
          }
        />
      </FieldGroup>
    </>
  );
}
