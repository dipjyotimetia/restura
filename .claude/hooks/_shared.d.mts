// Types for _shared.mjs, for the TypeScript tests that import it.

export interface ChangedFiles {
  committed: Set<string>;
  working: Set<string>;
  all: Set<string>;
}

// A stamp may hold only a judge pin or verdict (no verifiable code changed).
export interface VerifyStamp {
  ok?: boolean;
  signature?: string;
  at?: string;
  steps?: string[];
  manual?: number;
  judgePin?: { signature: string; branchSignature?: string | null; startedAt: number };
  judge?: {
    verdict: 'pass' | 'fail';
    signature: string;
    // Every changed file at record time, when the pin saw a clean tree and
    // nothing changed since; null otherwise.
    branchSignature?: string | null;
    reportPath?: string;
    reportSha256?: string;
    important?: number;
    depth?: string;
    round?: number;
    rubric?: string;
    at?: string;
  };
}

export function projectDir(): string;
// biome-ignore lint/suspicious/noExplicitAny: hook payloads are untyped JSON; each hook reads its own fields.
export function readPayload(): any;
export function projectRelative(file: string | undefined, cwd?: string): string | null;
export function binPath(name: string, cwd?: string): string | null;
export function mergeBase(cwd?: string): string;
export function changedFiles(cwd?: string): ChangedFiles;
export function firstTimeFor(markerName: string, signature: string, cwd?: string): boolean;
export function tsvField(value: unknown): string;
export function metricsPath(name: string, cwd?: string): string;
export function markerPath(markerName: string, cwd: string): string;
export function appendMetric(name: string, fields: unknown[], cwd?: string): void;

export const VERIFY_ROOTS: string[];
export const VERIFY_CODE_EXT: RegExp;
export function isVerifiable(path: string): boolean;
export function gitDir(cwd?: string): string | null;
export function repoRoot(cwd?: string): string | null;
export function branchDiff(file: string, cwd?: string): string;
export function contentSignature(files: Iterable<string>, cwd?: string): string;
export const VERIFY_STAMP: string;
export function readVerifyStamp(cwd?: string): VerifyStamp | null;
export function writeVerifyStamp(stamp: VerifyStamp, cwd?: string): boolean;
export const DEFAULT_JUDGE_PATHS: string[];
export function parseJudgePaths(reviewMd: unknown): string[] | null;
export const CHECK_DEFINITION_PATHS: string[];
export const CONTENT_TRIGGERS: Record<string, { file: string; pattern: RegExp }>;
export const DEFAULT_JUDGE_KEYWORDS: string[];
export function parseJudgeKeywords(reviewMd: unknown): string[];
export function contentTriggered(file: string, keywords: string[], cwd?: string): boolean;
export function judgePaths(cwd?: string): { paths: string[]; keywords: string[]; source: string };
export function needsJudge(file: string, paths: string[]): boolean;
export function verifyStatus(
  cwd?: string,
  changed?: Pick<ChangedFiles, 'all'> | null
): {
  files: string[];
  signature: string | null;
  verified: boolean;
  judgeFiles: string[];
  judgeSignature: string | null;
  judged: boolean;
};
