export type WindowsSignatureVerifier = (
  publisherNames: string[],
  installerPath: string,
  logger: {
    info(message?: unknown): void;
    warn(message?: unknown): void;
    error(message?: unknown): void;
  }
) => Promise<string | null>;

export type WindowsUpdateSignatureResult = { status: 'verified' } | { status: 'unenforced' };

export function readPublisherNames(appUpdateYaml: string): string[];

export function loadElectronUpdaterVerifier(): WindowsSignatureVerifier;

export function verifyWindowsUpdateSignature(
  installerPath: string,
  publisherNames: string[],
  verifySignature?: WindowsSignatureVerifier
): Promise<WindowsUpdateSignatureResult>;
