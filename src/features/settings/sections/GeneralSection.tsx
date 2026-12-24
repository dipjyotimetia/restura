import { Sliders } from 'lucide-react';
import { Segmented, ToggleField } from '@/components/ui/spatial';
import { NARROW_LAYOUT_REASON, useNarrowWorkspace } from '@/hooks/useNarrowWorkspace';
import { COLLECTION_SYNC_FLAG, useFlag } from '@/lib/shared/feature-flags';
import { useSettingsStore } from '@/store/useSettingsStore';
import { FieldGroup, FieldRow, SectionHeader } from '../components/SettingsSectionPrimitives';

export function GeneralSection() {
  const settings = useSettingsStore((s) => s.settings);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const isNarrowWorkspace = useNarrowWorkspace();
  // Every platform (share links, bucket sync; folder sync on desktop); hidden
  // when the collections.sync kill switch is off (ADR 0047).
  const collectionSyncAvailable = useFlag(COLLECTION_SYNC_FLAG);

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
                  {NARROW_LAYOUT_REASON} — stacked is used until the window is wider or the sidebar
                  is hidden.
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
              ariaLabel="Layout orientation"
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
      {collectionSyncAvailable && (
        <FieldGroup label="Collection sync & sharing">
          <FieldRow
            label="Turn on collection sync & sharing"
            hint="Turns on encrypted share links and syncing a collection with your own S3-compatible bucket. On desktop it also merges changes and conflict copies in folders synced by iCloud Drive, Dropbox, OneDrive, Syncthing or Nextcloud. Nothing is uploaded until you use one of these; secrets are stripped, and bucket sync can encrypt everything on your device before upload. Off by default."
            control={
              <ToggleField
                checked={settings.collectionSync?.enabled ?? false}
                onChange={(value) => {
                  // Desktop: the sync gate's opt-in subscriber (App.tsx)
                  // re-applies folder sync once main has the new gate.
                  updateSettings({
                    collectionSync: { ...settings.collectionSync, enabled: value },
                  });
                }}
                ariaLabel="Turn on collection sync & sharing"
              />
            }
          />
        </FieldGroup>
      )}
    </>
  );
}
