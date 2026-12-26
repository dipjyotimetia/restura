import type {
  ExternalSecretProfile,
  ExternalSecretProfileInput,
} from '@shared/secrets/external-secret-profile';
import { Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { InlineConfirm } from '@/components/shared/InlineConfirm';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { ToggleField } from '@/components/ui/spatial';
import { getElectronAPI, isElectron } from '@/lib/shared/platform';
import { useSettingsStore } from '@/store/useSettingsStore';
import {
  FieldGroup,
  FieldRow,
  FieldWarning,
  SectionHeader,
} from '../components/SettingsSectionPrimitives';

export function SecuritySection() {
  const settings = useSettingsStore((s) => s.settings);
  const updateSettings = useSettingsStore((s) => s.updateSettings);

  return (
    <>
      <SectionHeader title="Security" />
      <FieldGroup>
        <FieldRow
          label="Allow localhost"
          control={
            <ToggleField
              checked={settings.allowLocalhost ?? true}
              onChange={(value) => updateSettings({ allowLocalhost: value })}
              ariaLabel="Allow localhost"
            />
          }
        />
        <FieldRow
          label="Allow private network addresses"
          help={
            <>
              Allows 10.x, 172.16.x, 192.168.x, CGNAT and link-local addresses, for brokers too.
              Cloud metadata addresses stay blocked.
              {!isElectron() &&
                ' The hosted web app and a self-hosted server also apply their own network rules.'}
            </>
          }
          note={
            settings.allowPrivateIPs === true && (
              <FieldWarning>
                Requests and scripts can reach your internal network. Turn this off when you don't
                need it.
              </FieldWarning>
            )
          }
          control={
            <ToggleField
              checked={settings.allowPrivateIPs === true}
              onChange={(value) => updateSettings({ allowPrivateIPs: value })}
              ariaLabel="Allow private network addresses"
            />
          }
        />
      </FieldGroup>
    </>
  );
}

interface SecretHandleSummary {
  id: string;
  label?: string;
  scope?: string;
  createdAt: number;
}

type Provider = ExternalSecretProfile['provider'];

const PROVIDER_LABEL: Record<Provider, string> = {
  'aws-secrets-manager': 'AWS Secrets Manager',
  'google-secret-manager': 'Google Secret Manager',
  'azure-key-vault': 'Azure Key Vault',
};

export function buildExternalSecretProfileInput(
  provider: Provider,
  authKind: 'named-profile' | 'workload-identity',
  values: Record<string, string>
): ExternalSecretProfileInput | null {
  const label = values.label?.trim();
  const withLabel = label ? { label } : {};
  if (provider === 'aws-secrets-manager') {
    if (!values.region?.trim()) return null;
    return authKind === 'named-profile'
      ? {
          provider,
          region: values.region.trim(),
          auth: { kind: authKind, profile: values.profile?.trim() ?? '' },
          ...withLabel,
        }
      : {
          provider,
          region: values.region.trim(),
          auth: {
            kind: authKind,
            roleArn: values.roleArn?.trim() ?? '',
            tokenFile: values.tokenFile?.trim() ?? '',
            ...(values.sessionName?.trim() ? { sessionName: values.sessionName.trim() } : {}),
          },
          ...withLabel,
        };
  }
  if (provider === 'google-secret-manager') {
    return {
      provider,
      projectId: values.projectId?.trim() ?? '',
      auth: { kind: authKind, credentialConfigFile: values.credentialConfigFile?.trim() ?? '' },
      ...withLabel,
    };
  }
  return authKind === 'named-profile'
    ? {
        provider,
        vaultName: values.vaultName?.trim() ?? '',
        auth: {
          kind: authKind,
          ...(values.subscription?.trim() ? { subscription: values.subscription.trim() } : {}),
        },
        ...withLabel,
      }
    : {
        provider,
        vaultName: values.vaultName?.trim() ?? '',
        auth: {
          kind: authKind,
          tenantId: values.tenantId?.trim() ?? '',
          clientId: values.clientId?.trim() ?? '',
          tokenFile: values.tokenFile?.trim() ?? '',
        },
        ...withLabel,
      };
}

export function ExternalSecretProfiles() {
  const [profiles, setProfiles] = useState<ExternalSecretProfile[]>([]);
  const [provider, setProvider] = useState<Provider>('aws-secrets-manager');
  const [authKind, setAuthKind] = useState<'named-profile' | 'workload-identity'>('named-profile');
  const [editingId, setEditingId] = useState<string>();
  const [values, setValues] = useState<Record<string, string>>({});
  const [formOpen, setFormOpen] = useState(false);

  const refresh = useCallback(async () => {
    const result = await getElectronAPI()?.externalSecrets?.list();
    if (result) setProfiles(result.profiles);
  }, []);
  useEffect(() => void refresh(), [refresh]);

  const reset = () => {
    setFormOpen(false);
    setEditingId(undefined);
    setProvider('aws-secrets-manager');
    setAuthKind('named-profile');
    setValues({});
  };
  const set = (name: string, value: string) =>
    setValues((current) => ({ ...current, [name]: value }));
  const input = (name: string, label: string, required = true) => (
    <label className="space-y-1 text-sp-12 text-sp-muted">
      <span>{required ? label : `${label} (optional)`}</span>
      <Input
        value={values[name] ?? ''}
        onChange={(event) => set(name, event.target.value)}
        aria-required={required}
      />
    </label>
  );

  const save = async () => {
    const inputValue = buildExternalSecretProfileInput(provider, authKind, values);
    const api = getElectronAPI()?.externalSecrets;
    if (!api || !inputValue) {
      toast.error('Complete the required profile fields');
      return;
    }
    try {
      if (editingId) await api.update({ ...inputValue, id: editingId } as ExternalSecretProfile);
      else await api.create(inputValue);
      toast.success(editingId ? 'External profile updated' : 'External profile added');
      reset();
      await refresh();
    } catch {
      toast.error('Could not save the external profile');
    }
  };

  const edit = (profile: ExternalSecretProfile) => {
    setFormOpen(true);
    setEditingId(profile.id);
    setProvider(profile.provider);
    setAuthKind(profile.auth.kind);
    const common = { label: profile.label ?? '' };
    if (profile.provider === 'aws-secrets-manager') {
      setValues({
        ...common,
        region: profile.region,
        ...(profile.auth.kind === 'named-profile'
          ? { profile: profile.auth.profile }
          : {
              roleArn: profile.auth.roleArn,
              tokenFile: profile.auth.tokenFile,
              sessionName: profile.auth.sessionName ?? '',
            }),
      });
    } else if (profile.provider === 'google-secret-manager') {
      setValues({
        ...common,
        projectId: profile.projectId,
        credentialConfigFile: profile.auth.credentialConfigFile,
      });
    } else {
      setValues({
        ...common,
        vaultName: profile.vaultName,
        ...(profile.auth.kind === 'named-profile'
          ? { subscription: profile.auth.subscription ?? '' }
          : {
              tenantId: profile.auth.tenantId,
              clientId: profile.auth.clientId,
              tokenFile: profile.auth.tokenFile,
            }),
      });
    }
  };

  const remove = async (id: string) => {
    try {
      await getElectronAPI()?.externalSecrets?.delete(id);
      await refresh();
      toast.success('External profile deleted');
    } catch {
      toast.error('Could not delete the external profile');
    }
  };

  return (
    <FieldGroup
      label="External cloud profiles"
      help="A profile says where to find a secret in AWS, Google Cloud or Azure. It is encrypted on this device and holds no cloud credentials and no secret values."
    >
      {profiles.map((profile) => (
        <div key={profile.id} className="flex items-center gap-2 py-2">
          <span className="min-w-0 flex-1 truncate text-sp-13 text-sp-text">
            {profile.label || PROVIDER_LABEL[profile.provider]}
          </span>
          <Button variant="ghost" size="sm" onClick={() => edit(profile)}>
            Edit
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="hover:text-danger"
            onClick={() => void remove(profile.id)}
          >
            Delete
          </Button>
        </div>
      ))}
      {formOpen ? (
        <div className="space-y-3 py-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Select value={provider} onValueChange={(value) => setProvider(value as Provider)}>
              <SelectTrigger aria-label="Provider">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(PROVIDER_LABEL).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={authKind}
              onValueChange={(value) => setAuthKind(value as typeof authKind)}
            >
              <SelectTrigger aria-label="Sign-in method">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="named-profile">Named profile or CLI sign-in</SelectItem>
                <SelectItem value="workload-identity">Workload identity</SelectItem>
              </SelectContent>
            </Select>
            {input('label', 'Profile label', false)}
            {provider === 'aws-secrets-manager' && input('region', 'AWS region')}
            {provider === 'google-secret-manager' && input('projectId', 'Google project ID')}
            {provider === 'azure-key-vault' && input('vaultName', 'Azure vault name')}
            {authKind === 'named-profile' &&
              provider === 'aws-secrets-manager' &&
              input('profile', 'AWS profile name')}
            {authKind === 'named-profile' &&
              provider === 'google-secret-manager' &&
              input('credentialConfigFile', 'Google credential config path')}
            {authKind === 'named-profile' &&
              provider === 'azure-key-vault' &&
              input('subscription', 'Azure subscription', false)}
            {authKind === 'workload-identity' && provider === 'aws-secrets-manager' && (
              <>
                {input('roleArn', 'AWS role ARN')}
                {input('tokenFile', 'Web identity token file')}
                {input('sessionName', 'Session name', false)}
              </>
            )}
            {authKind === 'workload-identity' &&
              provider === 'google-secret-manager' &&
              input('credentialConfigFile', 'Google credential config path')}
            {authKind === 'workload-identity' && provider === 'azure-key-vault' && (
              <>
                {input('tenantId', 'Azure tenant ID')}
                {input('clientId', 'Azure client ID')}
                {input('tokenFile', 'Federated token file')}
              </>
            )}
          </div>
          <div className="flex gap-2">
            <Button size="sm" onClick={() => void save()}>
              Save profile
            </Button>
            <Button variant="ghost" size="sm" onClick={reset}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="py-3">
          <Button variant="outline" size="sm" onClick={() => setFormOpen(true)}>
            Add profile
          </Button>
        </div>
      )}
    </FieldGroup>
  );
}

/** Rows shown before "Show more". */
const FIRST_SECRETS = 10;

export function SecretsSection() {
  const [secrets, setSecrets] = useState<SecretHandleSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAll, setShowAll] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    try {
      const result = await getElectronAPI()?.secrets?.list();
      if (!result) return;
      if (result.ok) setSecrets(result.handles);
      else toast.error(`Failed to load secrets: ${result.error}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleDelete = async (id: string) => {
    const api = getElectronAPI();
    if (!api?.secrets?.delete) return;
    const result = await api.secrets.delete(id);
    if (!result.ok) {
      toast.error(`Failed to delete: ${result.error}`);
      return;
    }
    toast.success('Secret deleted');
    void refresh();
  };

  return (
    <>
      <SectionHeader title="Keychain secrets" />
      <FieldGroup label="Stored secrets">
        {!loading && secrets.length === 0 && (
          <p className="py-3 text-sp-13 text-sp-muted">
            No stored secrets. To add one, choose Save as secret next to a password field.
          </p>
        )}
        {(showAll ? secrets : secrets.slice(0, FIRST_SECRETS)).map((secret) => (
          <div key={secret.id} className="space-y-2 py-2">
            <div className="flex items-center gap-3">
              <span className="min-w-0 flex-1 truncate text-sp-13 text-sp-text">
                {secretLabel(secret)}
              </span>
              <span className="shrink-0 text-sp-12 text-sp-muted">
                {new Date(secret.createdAt).toLocaleDateString()}
              </span>
              <Button
                variant="ghost"
                size="icon-sm"
                className="text-sp-muted hover:text-danger"
                onClick={() => setPendingDelete(secret.id)}
                aria-label={`Delete secret ${secret.label || secret.id}`}
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </div>
            <InlineConfirm
              open={pendingDelete === secret.id}
              onOpenChange={(open) => {
                if (!open) setPendingDelete(null);
              }}
              title={`Delete “${secretLabel(secret)}”?`}
              description="Requests that use it will fail until you store a new value. This can't be undone."
              confirmText="Delete secret"
              variant="destructive"
              onConfirm={() => void handleDelete(secret.id)}
            />
          </div>
        ))}
        {!showAll && secrets.length > FIRST_SECRETS && (
          <div className="pt-1">
            <Button variant="ghost" size="sm" onClick={() => setShowAll(true)}>
              Show more
            </Button>
          </div>
        )}
      </FieldGroup>
      <ExternalSecretProfiles />
    </>
  );
}

function secretLabel(handle: SecretHandleSummary): string {
  return handle.label || `${handle.id.slice(0, 8)}…`;
}
