'use client';

import { ApiKeyAuthEditor } from './editors/ApiKeyAuthEditor';
import { AwsSignatureAuthEditor } from './editors/AwsSignatureAuthEditor';
import { BasicAuthEditor } from './editors/BasicAuthEditor';
import { BearerAuthEditor } from './editors/BearerAuthEditor';
import { DigestAuthEditor } from './editors/DigestAuthEditor';
import { NoAuthEditor } from './editors/NoAuthEditor';
import { NtlmAuthEditor } from './editors/NtlmAuthEditor';
import { OAuth1AuthEditor } from './editors/OAuth1AuthEditor';
import { OAuth2AuthEditor } from './editors/OAuth2AuthEditor';
import type { AuthEditorProps } from './editors/types';
import { WsseAuthEditor } from './editors/WsseAuthEditor';

/**
 * Renders only the request's own authentication configuration. Inheritance is
 * resolved at send time and intentionally remains the responsibility of
 * InheritedAuthHint/authInheritance rather than an editor concern.
 */
export default function AuthConfiguration({
  inherited,
  ...props
}: AuthEditorProps & { inherited?: boolean | undefined }) {
  let editor: React.ReactNode;

  switch (props.auth.type) {
    case 'basic':
      editor = <BasicAuthEditor {...props} />;
      break;
    case 'bearer':
      editor = <BearerAuthEditor {...props} />;
      break;
    case 'api-key':
      editor = <ApiKeyAuthEditor {...props} />;
      break;
    case 'oauth2':
      // Mounted only while OAuth 2.0 is selected: switching type unmounts it,
      // which aborts a running token flow instead of letting it write back.
      editor = <OAuth2AuthEditor {...props} />;
      break;
    case 'digest':
      editor = <DigestAuthEditor {...props} />;
      break;
    case 'aws-signature':
      editor = <AwsSignatureAuthEditor {...props} />;
      break;
    case 'oauth1':
      editor = <OAuth1AuthEditor {...props} />;
      break;
    case 'ntlm':
      editor = <NtlmAuthEditor {...props} />;
      break;
    case 'wsse':
      editor = <WsseAuthEditor {...props} />;
      break;
    case 'none':
    default:
      editor = <NoAuthEditor inherited={inherited} />;
  }

  return <div className="space-y-5">{editor}</div>;
}
