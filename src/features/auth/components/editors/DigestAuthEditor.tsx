import { Input } from '@/components/ui/input';
import SecretInput from '../SecretInput';
import type { AuthEditorProps } from './types';

export function DigestAuthEditor({ auth, onChange }: AuthEditorProps) {
  // Seed both fields so a partial entry remains schema-valid while it is edited.
  const digest = auth.digest ?? { username: '', password: '' };

  return (
    <div className="space-y-4">
      <div>
        <label htmlFor="auth-digest-username" className="text-sm font-medium mb-2 block">
          Username
        </label>
        <Input
          id="auth-digest-username"
          value={auth.digest?.username || ''}
          onChange={(event) =>
            onChange({ ...auth, digest: { ...digest, username: event.target.value } })
          }
          placeholder="Enter username"
        />
      </div>
      <div>
        <label htmlFor="auth-digest-password" className="text-sm font-medium mb-2 block">
          Password
        </label>
        <SecretInput
          id="auth-digest-password"
          value={auth.digest?.password}
          onChange={(password) => onChange({ ...auth, digest: { ...digest, password } })}
          placeholder="Enter password"
          storageLabel="digest.password"
        />
      </div>
    </div>
  );
}
