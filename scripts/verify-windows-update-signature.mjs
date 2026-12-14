import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { load as loadYaml } from 'js-yaml';

/**
 * Windows updater signature contract.
 *
 * electron-builder writes `publisherName` into the packaged
 * `resources/app-update.yml`. From then on, that install's electron-updater
 * refuses every NSIS update whose Authenticode signer does not match one of
 * those names (NsisUpdater.verifySignature). An installer shipped with a
 * `publisherName` but without a matching signature can therefore never update
 * itself again: v1.20.0 and older shipped `publisherName: [Restura]` while the
 * Windows build was unsigned, so those installs reject every later release
 * (Sentry RESTURA-6).
 *
 * This check runs on the Windows release leg, before attestation and upload,
 * and runs electron-updater's own verifier against the freshly built installer
 * with the names the new build will enforce. It fails the release when the two
 * disagree. With no `publisherName` (no Windows certificate configured),
 * electron-updater skips the check, so this only warns.
 */

/** Read `publisherName` from an app-update.yml text; an empty list means "not enforced". */
export function readPublisherNames(appUpdateYaml) {
  const config = /** @type {{ publisherName?: unknown } | null | undefined} */ (
    loadYaml(appUpdateYaml)
  );
  const raw = config && typeof config === 'object' ? config.publisherName : undefined;
  if (raw == null) return [];
  const names = Array.isArray(raw) ? raw : [raw];
  return names.map((name) => String(name).trim()).filter((name) => name.length > 0);
}

/** electron-updater's verifier, so this check and the installed app agree exactly. */
export function loadElectronUpdaterVerifier() {
  const require = createRequire(import.meta.url);
  const verifier = require('electron-updater/out/windowsExecutableCodeSignatureVerifier');
  if (typeof verifier.verifySignature !== 'function') {
    throw new Error('electron-updater no longer exports verifySignature; update this check');
  }
  return verifier.verifySignature;
}

const quietLogger = {
  info: () => {},
  warn: (message) => console.warn(message),
  error: (message) => console.error(message),
};

/**
 * @returns {Promise<{ status: 'verified' } | { status: 'unenforced' }>}
 * @throws when app-update.yml names publishers the installer is not signed by.
 */
export async function verifyWindowsUpdateSignature(
  installerPath,
  publisherNames,
  verifySignature = loadElectronUpdaterVerifier()
) {
  if (publisherNames.length === 0) return { status: 'unenforced' };

  const failure = await verifySignature(publisherNames, installerPath, quietLogger);
  if (failure != null) {
    throw new Error(
      `${path.basename(installerPath)} does not pass the signature check that installed ` +
        `copies will run on it (publisherName: ${publisherNames.join(', ')}). ` +
        'Every install of this release would refuse its next update. Sign the Windows build ' +
        'with a certificate whose subject matches, or let electron-builder derive ' +
        `publisherName from the certificate.\n${failure}`
    );
  }
  return { status: 'verified' };
}

async function main(args) {
  const [installerPath, appUpdateYmlPath] = args;
  if (!installerPath || !appUpdateYmlPath) {
    throw new Error(
      'Usage: node scripts/verify-windows-update-signature.mjs <Setup.exe> <app-update.yml>'
    );
  }
  const publisherNames = readPublisherNames(readFileSync(appUpdateYmlPath, 'utf8'));
  const result = await verifyWindowsUpdateSignature(installerPath, publisherNames);
  if (result.status === 'unenforced') {
    console.log(
      '::warning title=Windows updates are not signature-checked::' +
        'This build has no publisherName (no Windows certificate), so installed copies accept ' +
        'any update whose SHA-512 matches latest.yml. Configure WIN_CSC_LINK to turn the ' +
        'Authenticode check on.'
    );
    return;
  }
  console.log(`Windows installer signature matches publisherName (${publisherNames.join(', ')}).`);
}

const entryPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entryPath === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
