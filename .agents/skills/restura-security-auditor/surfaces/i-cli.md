# I. CLI (`cli/src/runner/`)

- Executors call `validateURL` with `allowPrivateIPs: false`. Localhost is allowed only with `--allow-localhost`, which defaults to false.
- HTTP goes through `executeHttpProxy`, so redirects are re-validated.
- External secrets are materialised after variable expansion, never template-expanded.
- NTLM and other desktop-only auth refuse instead of sending without auth.
- File arguments and report outputs must not let collection data choose paths outside what the user passed.
