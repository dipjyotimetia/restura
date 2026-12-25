import { Palette } from 'lucide-react';
import { useTheme } from 'next-themes';
import { Floater, Segmented, ToggleField } from '@/components/ui/spatial';
import { cn } from '@/lib/shared/utils';
import { withViewTransition } from '@/lib/shared/viewTransition';
import { useSettingsStore } from '@/store/useSettingsStore';
import { SPATIAL_ACCENT_PRESETS, type UiDensity } from '@/types';
import {
  FieldGroup,
  FieldRow,
  SectionHeader,
  SectionLabel,
} from '../components/SettingsSectionPrimitives';

export function AppearanceSection() {
  const accent = useSettingsStore((s) => s.settings.accent ?? '#2e91ff');
  const followProtocol = useSettingsStore((s) => s.settings.accentFollowsProtocol ?? false);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const density = useSettingsStore((s) => s.settings.density ?? 'comfortable');
  const { theme, setTheme } = useTheme();
  const currentTheme = (theme ?? 'system') as 'light' | 'dark' | 'system';

  return (
    <>
      <SectionHeader
        icon={Palette}
        title="Appearance"
        description="Pick your accent color, theme and density."
      />
      <section className="mt-5 first:mt-0">
        <SectionLabel>Accent</SectionLabel>
        <Floater radius="window" elevation="float" className="p-4">
          <div className="text-sp-13 font-medium text-sp-text mb-1">Accent color</div>
          <div className="text-sp-11-5 text-sp-muted mb-4">
            Used for active highlights, focus rings, and the Send button.
          </div>
          <div className="flex items-center gap-3">
            {SPATIAL_ACCENT_PRESETS.map((preset) => {
              const isActive = preset === accent;
              return (
                <button
                  key={preset}
                  type="button"
                  aria-label={`Accent ${preset}`}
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
          <div className="mt-4 flex items-center justify-between gap-4 border-t border-sp-line pt-4">
            <div>
              <div className="text-sp-12-5 font-medium text-sp-text">Match accent to protocol</div>
              <div className="text-sp-11-5 text-sp-muted">
                Use the active tab's protocol color (HTTP blue, gRPC green, …) so you always know
                which protocol you're in. The color above stays the fallback.
              </div>
            </div>
            <ToggleField
              checked={followProtocol}
              onChange={(value) => updateSettings({ accentFollowsProtocol: value })}
              ariaLabel="Match accent to protocol"
            />
          </div>
        </Floater>
      </section>
      <FieldGroup label="Theme">
        <FieldRow
          label="Color scheme"
          hint="Follows your system when set to System."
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
              ariaLabel="Color scheme"
            />
          }
        />
        <FieldRow
          label="Density"
          hint="Compact tightens padding and spacing so more fits on screen."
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
      </FieldGroup>
    </>
  );
}
