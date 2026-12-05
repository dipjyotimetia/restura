import { Sliders } from 'lucide-react';
import { Segmented, ToggleField } from '@/components/ui/spatial';
import { NARROW_LAYOUT_REASON, useNarrowWorkspace } from '@/hooks/useNarrowWorkspace';
import { useSettingsStore } from '@/store/useSettingsStore';
import { FieldGroup, FieldRow, SectionHeader } from '../components/SettingsSectionPrimitives';

export function GeneralSection() {
  const settings = useSettingsStore((s) => s.settings);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const isNarrowWorkspace = useNarrowWorkspace();

  return (
    <>
      <SectionHeader icon={Sliders} title="General" description="Layout and privacy." />
      <FieldGroup label="Layout">
        <FieldRow
          label="Layout orientation"
          hint={
            isNarrowWorkspace ? (
              <>
                Side-by-side or stacked request/response.{' '}
                <span role="note" className="text-warning">
                  {NARROW_LAYOUT_REASON} — stacked is used until the window is at least 1280px wide.
                </span>
              </>
            ) : (
              'Side-by-side or stacked request/response.'
            )
          }
          control={
            <Segmented<'vertical' | 'horizontal'>
              value={settings.layoutOrientation ?? 'horizontal'}
              onChange={(value) => updateSettings({ layoutOrientation: value })}
              options={[
                { value: 'horizontal', label: 'Horizontal' },
                { value: 'vertical', label: 'Vertical' },
              ]}
            />
          }
        />
      </FieldGroup>
      <FieldGroup label="Privacy">
        <FieldRow
          label="Send crash and error reports"
          hint="Helps fix bugs. Only the error message, stack, app version, and browser/OS info are sent — never request payloads, URLs, headers, or response bodies. On desktop this also sends session health with a random install ID, so we can count active installs. Turning this off deletes the ID."
          control={
            <ToggleField
              checked={settings.telemetry?.errorsEnabled ?? true}
              onChange={(value) => updateSettings({ telemetry: { errorsEnabled: value } })}
              ariaLabel="Send crash and error reports"
            />
          }
        />
      </FieldGroup>
    </>
  );
}
