import { isLoopbackAddress } from '@shared/protocol/url-validation';
import { useConfirmDialog } from '@/components/shared/ConfirmDialog';
import {
  CLEARTEXT_CREDENTIALS_CONFIRM,
  type CredentialSources,
  carriesCredentials,
  isCleartextSocketUrl,
} from '@/lib/shared/browserSocketPolicy';

type GuardSources = CredentialSources & { force?: boolean };

/** This computer: nobody on a network path can read what goes there. */
function staysOnThisComputer(url: string): boolean {
  try {
    const { hostname } = new URL(url.trim());
    return isLoopbackAddress(hostname) || hostname.endsWith('.localhost');
  } catch {
    return false;
  }
}

/** True when connecting to `url` would send credentials unencrypted (ws:// / http://). */
export function needsCleartextConfirm(url: string, sources: GuardSources): boolean {
  if (!isCleartextSocketUrl(url) || staysOnThisComputer(url)) return false;
  return sources.force === true || carriesCredentials({ url, ...sources });
}

/**
 * Asks before a socket client sends credentials over ws:// or http:// (#898).
 * Callers check `needsConfirm` first and only await `confirm()` when it
 * is true, so the common path stays synchronous. Render `Dialog` once.
 */
export function useCleartextCredentialsGuard() {
  const { confirm, DialogComponent } = useConfirmDialog(CLEARTEXT_CREDENTIALS_CONFIRM);
  return { needsConfirm: needsCleartextConfirm, confirm, Dialog: DialogComponent };
}
