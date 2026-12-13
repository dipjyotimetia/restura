# D. Exporters, codegen and sharing

- **Redaction:**
  - Every collection export goes through `redactCollectionSecrets` unless the user explicitly chooses "include secrets".
  - Renderer and main (`collection-export-redactor.ts`) share the one list `SECRET_FIELDS_BY_AUTH_BLOCK` (`shared/secrets/auth-fields.ts`); a second list is a finding.
  - Credential-named urlencoded and form-data rows and nested OAuth2 params are counted and blanked.
  - Postman exports never write sidecar keychain-handle objects.
- **Codegen:**
  - Every generator emits method, URL, headers and body as inert literals (`escapeShell` / `shellMethodWord`, single-quoted PHP/Ruby).
  - It never prints a handle's plaintext, and replaces secret variables and credentials with placeholders when `maskSecrets` is on.
  - This applies to "Copy as cURL" in the console too.
