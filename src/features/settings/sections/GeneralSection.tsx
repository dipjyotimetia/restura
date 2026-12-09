import { Sliders } from 'lucide-react';
import { Segmented, ToggleField } from '@/components/ui/spatial';
import { NARROW_LAYOUT_REASON, useNarrowWorkspace } from '@/hooks/useNarrowWorkspace';
import { COLLECTION_SYNC_FLAG, useFlag } from '@/lib/shared/feature-flags';
import { isElectron } from '@/lib/shared/platform';
import { applyFolderSyncSetting } from '@/store/useFileCollectionStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import { FieldGroup, FieldRow, SectionHeader } from '../components/SettingsSectionPrimitives';

export function GeneralSection() {
  const settings = useSettingsStore((s) => s.settings);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const isNarrowWorkspace = useNarrowWorkspace();
  // Desktop only (capability collections.folderSync); hidden when the kill switch is off.
  const folderSyncAvailable = useFlag(COLLECTION_SYNC_FLAG) && isElectron();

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
      {folderSyncAvailable && (
        <FieldGroup label="Folder sync">
          <FieldRow
            label="Merge cloud-drive conflict copies"
            hint="For file collections in a folder synced by iCloud Drive, Dropbox, OneDrive, Syncthing or Nextcloud. Restura detects the conflict copies these clients create when two people edit at once, merges changes that do not overlap, and asks you about the rest. It keeps the last-synced version of each file on this computer only. Off by default."
            control={
              <ToggleField
                checked={settings.collectionSync?.enabled ?? false}
                onChange={(value) => {
                  updateSettings({
                    collectionSync: { ...settings.collectionSync, enabled: value },
                  });
                  void applyFolderSyncSetting();
                }}
                ariaLabel="Merge cloud-drive conflict copies"
              />
            }
          />
        </FieldGroup>
      )}
    </>
  );
}
