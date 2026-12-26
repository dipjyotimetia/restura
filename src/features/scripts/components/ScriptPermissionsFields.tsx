import { useId } from 'react';
import { Label } from '@/components/ui/label';
import { HelpTip } from '@/components/ui/spatial';
import { Switch } from '@/components/ui/switch';
import {
  FULL_COOKIE_JAR_SETTING_LABEL,
  VAULT_SETTING_LABEL,
} from '@/features/scripts/lib/scriptPermissions';
import { FieldWarning } from '@/features/settings/components/SettingsSectionPrimitives';
import type { CollectionScriptPermissions } from '@/types';

interface Props {
  value: CollectionScriptPermissions;
  onChange: (next: CollectionScriptPermissions) => void;
}

/**
 * The per-collection script permission switches (Collection settings >
 * Scripts). Both are off by default: scripts in imported or shared collections
 * must not reach the vault or other sites' cookies unless the user allows it.
 */
export default function ScriptPermissionsFields({ value, onChange }: Props) {
  const vaultId = useId();
  const jarId = useId();
  return (
    <fieldset className="space-y-2">
      <legend className="text-xs font-medium">Script permissions</legend>
      <p className="text-xs text-muted-foreground">
        Allow these only for collections whose scripts you trust: with vault access they can read,
        change and delete your vault secrets. Both are stored on this device and start off in
        imported and shared collections.
      </p>
      <div className="flex items-center gap-2">
        <Switch
          id={vaultId}
          checked={value.vault === true}
          onCheckedChange={(vault) => onChange({ ...value, vault })}
        />
        <Label htmlFor={vaultId} className="text-xs">
          {VAULT_SETTING_LABEL}
        </Label>
      </div>
      <div className="flex items-center gap-2">
        <Switch
          id={jarId}
          checked={value.fullCookieJar === true}
          onCheckedChange={(fullCookieJar) => onChange({ ...value, fullCookieJar })}
        />
        <Label htmlFor={jarId} className="text-xs">
          {FULL_COOKIE_JAR_SETTING_LABEL}
        </Label>
        <HelpTip label={FULL_COOKIE_JAR_SETTING_LABEL}>
          When off, scripts reach only the cookies of the current request's host.
        </HelpTip>
      </div>
      {value.fullCookieJar === true && (
        <FieldWarning>Scripts can read and change the cookies of every site.</FieldWarning>
      )}
    </fieldset>
  );
}
