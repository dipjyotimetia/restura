import { useCallback, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Segmented, ToggleField } from '@/components/ui/spatial';
import { getElectronAPI, isElectron } from '@/lib/shared/platform';
import { useSettingsStore } from '@/store/useSettingsStore';
import { DEFAULT_AUTO_UPDATE_SETTINGS } from '@/types';
import { FieldGroup, FieldRow, SectionHeader } from '../components/SettingsSectionPrimitives';
import { ReleaseNotesPanel } from './ReleaseNotesPanel';

export function UpdatesSection() {
  const version = import.meta.env.VITE_APP_VERSION || '0.0.0';
  const settings = useSettingsStore((s) => s.settings);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const autoUpdate = settings.autoUpdate ?? DEFAULT_AUTO_UPDATE_SETTINGS;

  const desktop = isElectron();
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<string | null>(null);

  const handleCheck = useCallback(async () => {
    const api = getElectronAPI();
    if (!api) return;
    setChecking(true);
    setCheckResult(null);
    try {
      const res = await api.updater.check();
      if (res.error) setCheckResult(`Check failed: ${res.error}`);
      else if (res.updateAvailable)
        setCheckResult(
          res.version ? `Version ${res.version} is available` : 'An update is available'
        );
      else setCheckResult(res.message ?? "You're up to date");
    } finally {
      setChecking(false);
    }
  }, []);

  return (
    <>
      <SectionHeader title="Updates" />
      <FieldGroup>
        <FieldRow
          label="Current version"
          note={checkResult && <span role="status">{checkResult}</span>}
          control={
            <div className="flex items-center gap-3">
              <span className="text-sp-13 text-sp-muted">{version}</span>
              {desktop && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handleCheck()}
                  loading={checking}
                >
                  Check for updates
                </Button>
              )}
            </div>
          }
        />
        {desktop && (
          <>
            <FieldRow
              label="Download updates automatically"
              control={
                <ToggleField
                  checked={autoUpdate.autoDownload}
                  onChange={(v) =>
                    updateSettings({ autoUpdate: { ...autoUpdate, autoDownload: v } })
                  }
                  ariaLabel="Download updates automatically"
                />
              }
            />
            <FieldRow
              label="Release channel"
              help="Beta gets pre-release versions."
              control={
                <Segmented<'stable' | 'beta'>
                  value={autoUpdate.channel}
                  onChange={(v) => updateSettings({ autoUpdate: { ...autoUpdate, channel: v } })}
                  options={[
                    { value: 'stable', label: 'Stable' },
                    { value: 'beta', label: 'Beta' },
                  ]}
                  ariaLabel="Release channel"
                />
              }
            />
          </>
        )}
      </FieldGroup>
      <ReleaseNotesPanel channel={desktop ? autoUpdate.channel : 'stable'} />
    </>
  );
}
