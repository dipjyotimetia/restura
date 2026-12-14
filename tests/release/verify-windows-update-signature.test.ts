import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  loadElectronUpdaterVerifier,
  readPublisherNames,
  verifyWindowsUpdateSignature,
} from '../../scripts/verify-windows-update-signature.mjs';

// The two shapes electron-builder wrote into resources/app-update.yml:
// v1.20.0 (hardcoded publisherName, unsigned) and v1.23.0 (none).
const appUpdateWithPublisher = [
  'owner: dipjyotimetia',
  'repo: restura',
  'provider: github',
  'releaseType: release',
  'updaterCacheDirName: restura-updater',
  'publisherName:',
  '  - Restura',
  '',
].join('\n');

const appUpdateWithoutPublisher = [
  'owner: dipjyotimetia',
  'repo: restura',
  'provider: github',
  'releaseType: release',
  'updaterCacheDirName: restura-updater',
  '',
].join('\n');

describe('readPublisherNames', () => {
  it('reads the list electron-updater enforces', () => {
    expect(readPublisherNames(appUpdateWithPublisher)).toEqual(['Restura']);
  });

  it('accepts a single string as electron-updater does', () => {
    const yaml = 'provider: github\npublisherName: Dipjyoti Metia\n';
    expect(readPublisherNames(yaml)).toEqual(['Dipjyoti Metia']);
  });

  it('treats a missing publisherName as not enforced', () => {
    expect(readPublisherNames(appUpdateWithoutPublisher)).toEqual([]);
  });
});

describe('verifyWindowsUpdateSignature', () => {
  it('fails when the installer does not pass the check installed copies will run', async () => {
    // The failure string electron-updater returned to v1.18.1 for 1.23.0.
    const failure = 'publisherNames: Restura, raw info: {"SignerCertificate": null}';
    const verify = vi.fn().mockResolvedValue(failure);
    const installer = 'dist/installers/Restura Setup 1.24.0.exe';

    await expect(verifyWindowsUpdateSignature(installer, ['Restura'], verify)).rejects.toThrow(
      /Restura Setup 1\.24\.0\.exe does not pass the signature check/
    );
    expect(verify).toHaveBeenCalledWith(['Restura'], installer, expect.any(Object));
  });

  it('passes when the signer matches a publisher name', async () => {
    const verify = vi.fn().mockResolvedValue(null);

    const result = await verifyWindowsUpdateSignature('Setup.exe', ['Dipjyoti Metia'], verify);
    expect(result).toEqual({ status: 'verified' });
  });

  it('does not run the verifier when the build enforces no publisher', async () => {
    const verify = vi.fn();

    const result = await verifyWindowsUpdateSignature('Setup.exe', [], verify);
    expect(result).toEqual({ status: 'unenforced' });
    expect(verify).not.toHaveBeenCalled();
  });

  it('uses the verifier that ships inside the app', () => {
    expect(loadElectronUpdaterVerifier()).toBeTypeOf('function');
  });
});

describe('Windows release leg', () => {
  const desktopWorkflow = readFileSync(
    resolve(process.cwd(), '.github/workflows/release-desktop.yml'),
    'utf8'
  );

  it('checks the updater signature contract after building and before handing off', () => {
    const buildIndex = desktopWorkflow.indexOf('- name: Build + sign installers');
    const checkIndex = desktopWorkflow.indexOf('- name: Verify Windows updater signature contract');
    const uploadIndex = desktopWorkflow.indexOf('- name: Upload installers for attestation');

    expect(buildIndex).toBeGreaterThan(-1);
    expect(checkIndex).toBeGreaterThan(buildIndex);
    expect(uploadIndex).toBeGreaterThan(checkIndex);

    const step = desktopWorkflow.slice(checkIndex, uploadIndex);
    expect(step).toContain("if: ${{ runner.os == 'Windows' }}");
    expect(step).toContain('set -euo pipefail');
    expect(step).toContain('dist/installers/win-unpacked/resources/app-update.yml');
    expect(step).toContain('node scripts/verify-windows-update-signature.mjs');
  });
});

describe('electron-builder Windows config', () => {
  const configPath = resolve(process.cwd(), 'electron-builder.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));

  it('lets electron-builder derive publisherName from the signing certificate', () => {
    // A hardcoded name must equal the certificate subject exactly, or every
    // install refuses its next update. With none, electron-builder takes it
    // from WIN_CSC_LINK once a certificate exists, and writes none while the
    // build is unsigned.
    expect(config.win?.publisherName).toBeUndefined();
    expect(config.win?.signtoolOptions?.publisherName).toBeUndefined();
    expect(config.win?.verifyUpdateCodeSignature).toBe(true);
  });
});
