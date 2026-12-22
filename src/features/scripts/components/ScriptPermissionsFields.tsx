import { useId } from 'react';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  FULL_COOKIE_JAR_SETTING_LABEL,
  VAULT_SETTING_LABEL,
} from '@/features/scripts/lib/scriptPermissions';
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
    <fieldset className="space-y-2 rounded-sp-card border border-sp-line p-3">
      <legend className="px-1 text-xs font-medium">Script permissions</legend>
      <p className="text-xs text-muted-foreground">
        Only allow these for collections whose scripts you trust. They are stored on this device,
        not in the collection, so imported and shared collections start with both off.
      </p>
      <div className="flex items-start gap-2">
        <Switch
          id={vaultId}
          checked={value.vault === true}
          onCheckedChange={(vault) => onChange({ ...value, vault })}
        />
        <Label htmlFor={vaultId} className="text-xs font-normal">
          <span className="font-medium">{VAULT_SETTING_LABEL}</span>
          <span className="block text-muted-foreground">
            Scripts can read, change and delete vault secrets with rs.vault (pm.vault).
          </span>
        </Label>
      </div>
      <div className="flex items-start gap-2">
        <Switch
          id={jarId}
          checked={value.fullCookieJar === true}
          onCheckedChange={(fullCookieJar) => onChange({ ...value, fullCookieJar })}
        />
        <Label htmlFor={jarId} className="text-xs font-normal">
          <span className="font-medium">{FULL_COOKIE_JAR_SETTING_LABEL}</span>
          <span className="block text-muted-foreground">
            Off: pm.cookies.jar() reaches only cookies for the current request's host.
          </span>
        </Label>
      </div>
    </fieldset>
  );
}
