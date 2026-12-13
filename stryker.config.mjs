// Mutation testing config, driven by `npm run mutation:changed`
// (scripts/mutation-changed.mjs), which passes `--mutate` with the changed
// files. Not a full-repo run: mutating everything takes hours. See
// docs/audits/harness-audit-2026-12-13-guardrails.md (gap 2).
/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  testRunner: 'vitest',
  plugins: ['@stryker-mutator/vitest-runner'],
  // mutation-changed.mjs generates a config that runs only the tests that
  // import the mutated files; a bare `stryker run` falls back to the full suite.
  vitest: {
    configFile: process.env.RESTURA_MUTATION_VITEST_CONFIG ?? 'vitest.config.ts',
    related: false,
  },
  coverageAnalysis: 'perTest',
  reporters: ['json', 'clear-text'],
  jsonReporter: { fileName: '.stryker-tmp/mutation-report.json' },
  tempDirName: '.stryker-tmp',
  cleanTempDir: 'always',
  // TypeScript 7 ships without the JS compiler API that Stryker's tsconfig
  // preprocessor calls, and Stryker has no switch for that preprocessor: it runs
  // whenever `tsconfigFile` exists. So this names a file that must never exist.
  // Vitest transpiles on its own. mutation-changed.mjs fails if it appears.
  tsconfigFile: '.stryker-no-tsconfig.json',
  // The sandbox copies the repo; skip what no unit test imports (and the
  // symlinked skill folders, which the copier cannot handle).
  ignorePatterns: [
    '/.agents',
    '/.claude',
    '/.codex',
    '/.github',
    '/.husky',
    '/docs',
    '/docs-site',
    '/e2e',
    '/e2e-electron',
    '/evals',
    '/extension',
    '/site',
    '/social-preview.png',
  ],
  ignoreStatic: true,
  concurrency: 4,
  timeoutMS: 30000,
};
