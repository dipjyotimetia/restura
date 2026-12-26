import { useTheme } from 'next-themes';
import { useState } from 'react';
import { InlineConfirm } from '@/components/shared/InlineConfirm';
import { Button } from '@/components/ui/button';
import { Segmented, ToggleField } from '@/components/ui/spatial';
import { NARROW_LAYOUT_REASON, useNarrowWorkspace } from '@/hooks/useNarrowWorkspace';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { COLLECTION_SYNC_FLAG, useFlag } from '@/lib/shared/feature-flags';
import { getElectronAPI } from '@/lib/shared/platform';
import { useSettingsStore } from '@/store/useSettingsStore';
import {
  FieldGroup,
  FieldRow,
  FieldWarning,
  SectionHeader,
} from '../components/SettingsSectionPrimitives';

export function GeneralSection() {
  const settings = useSettingsStore((s) => s.settings);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const isNarrowWorkspace = useNarrowWorkspace();
  // Every platform (share links, bucket sync; folder sync on desktop); hidden
  // when the collections.sync kill switch is off (ADR 0047).
  const collectionSyncAvailable = useFlag(COLLECTION_SYNC_FLAG);

  return (
    <>
      <SectionHeader title="General" />
      <FieldGroup>
        <FieldRow
          label="Request and response layout"
          note={
            isNarrowWorkspace && (
              <FieldWarning>
                {NARROW_LAYOUT_REASON}. Stacked is used until the window is wider or the sidebar is
                hidden.
              </FieldWarning>
            )
          }
          control={
            <Segmented<'vertical' | 'horizontal'>
              value={settings.layoutOrientation ?? 'horizontal'}
              onChange={(value) => updateSettings({ layoutOrientation: value })}
              options={[
                { value: 'horizontal', label: 'Side by side' },
                { value: 'vertical', label: 'Stacked' },
              ]}
              ariaLabel="Request and response layout"
            />
          }
        />
        {collectionSyncAvailable && (
          <FieldRow
            label="Collection sync and sharing"
            help={
              <>
                Adds encrypted share links and sync with your own S3-compatible bucket, which can
                encrypt everything on your device before upload.{' '}
                {hasCapability('collections.folderSync') &&
                  'Also merges changes and conflict copies in folders synced by iCloud Drive, Dropbox, OneDrive, Syncthing or Nextcloud. '}
                Nothing is uploaded until you use one of these, and secrets are left out.
              </>
            }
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
                ariaLabel="Collection sync and sharing"
              />
            }
          />
        )}
        <FieldRow
          label="Send crash and error reports"
          // The desktop bridge that passes this choice on is also what counts launches.
          {...(getElectronAPI()?.telemetry
            ? {
                note: 'Reports include the error, stack trace, app version and system version, never your requests or responses. Each launch is also reported with a random install ID.',
                help: "Error reports don't carry the install ID. Turning this off deletes it.",
              }
            : {
                note: 'Reports include the error, stack trace, app build and browser version, never your requests or responses.',
              })}
          control={
            <ToggleField
              checked={settings.telemetry?.errorsEnabled ?? true}
              onChange={(value) => updateSettings({ telemetry: { errorsEnabled: value } })}
              ariaLabel="Send crash and error reports"
            />
          }
        />
      </FieldGroup>
      <ResetSettings />
    </>
  );
}

function ResetSettings() {
  const resetSettings = useSettingsStore((s) => s.resetSettings);
  const { setTheme } = useTheme();
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="mt-8 space-y-3">
      <Button variant="outline" size="sm" onClick={() => setConfirming(true)}>
        Reset all settings
      </Button>
      <InlineConfirm
        open={confirming}
        onOpenChange={setConfirming}
        title="Reset all settings?"
        description="Every setting returns to its default, except whether crash and error reports are sent and how many history items are kept. Collections, environments, history and secrets are not affected."
        confirmText="Reset settings"
        variant="destructive"
        onConfirm={() => {
          resetSettings();
          // next-themes keeps the theme on its own; the setting alone changes nothing.
          setTheme(useSettingsStore.getState().settings.theme);
        }}
      />
    </div>
  );
}
