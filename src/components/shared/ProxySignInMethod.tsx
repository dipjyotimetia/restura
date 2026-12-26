import type { ProxyAuthScheme } from '@shared/types/security';
import { Segmented } from '@/components/ui/spatial';

export const PROXY_SIGN_IN_HINTS: Record<ProxyAuthScheme, string> = {
  basic: 'Sends the user name and password to the proxy.',
  ntlm: 'Proves the password without sending it. Write the user name as DOMAIN\\user.',
  negotiate: 'Uses the ticket of the account you are signed in to this computer with.',
};

/** Picks how to sign in to an HTTP(S) proxy. */
export function ProxySignInMethod({
  value = 'basic',
  onChange,
  className,
}: {
  value?: ProxyAuthScheme | undefined;
  onChange: (scheme: ProxyAuthScheme) => void;
  /** A width; the choices then share it equally. */
  className?: string;
}) {
  return (
    <Segmented<ProxyAuthScheme>
      options={[
        { value: 'basic', label: 'Basic', title: PROXY_SIGN_IN_HINTS.basic },
        { value: 'ntlm', label: 'NTLM', title: PROXY_SIGN_IN_HINTS.ntlm },
        { value: 'negotiate', label: 'Kerberos', title: PROXY_SIGN_IN_HINTS.negotiate },
      ]}
      value={value}
      onChange={onChange}
      size="sm"
      ariaLabel="Proxy sign-in method"
      {...(className && { className, fullWidth: true })}
    />
  );
}
