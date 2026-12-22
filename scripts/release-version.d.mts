export function nextVersion(current: string, bump: string, prereleaseIdentifier?: string): string;

export function runCli(
  argv: string[],
  io: {
    read: (file: string) => string;
    write: (file: string, text: string) => void;
    log: (line: string) => void;
  }
): void;
