import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

function workflowExpressionFor(source: string, key: string): string {
  const match = source.match(new RegExp(`^\\s*${key}:\\s*\\$\\{\\{([^\\n]+)\\}\\}`, 'm'));
  expect(match, `${key} must be defined`).not.toBeNull();
  return match?.[1]?.replace(/\\s+/g, ' ').trim() ?? '';
}

describe('release workflow Sentry guardrails', () => {
  const workflow = readFileSync(resolve(process.cwd(), '.github/workflows/release.yml'), 'utf8');
  // release.yml calls one workflow per target; the desktop and Docker jobs live there.
  const desktopWorkflow = readFileSync(
    resolve(process.cwd(), '.github/workflows/release-desktop.yml'),
    'utf8'
  );
  const dockerWorkflow = readFileSync(
    resolve(process.cwd(), '.github/workflows/release-docker.yml'),
    'utf8'
  );

  it('merges release candidates directly through the App bypass without waiting for candidate CI', () => {
    expect(workflow).toContain('Prepare stable release pull request');
    expect(workflow).toContain('peter-evans/create-pull-request@');
    expect(workflow).toContain('actions/create-github-app-token@');
    expect(workflow).toContain('RELEASE_PR_APP_ID');
    expect(workflow).toContain('RELEASE_PR_APP_PRIVATE_KEY');
    expect(workflow).toContain('token: ${{ steps.release-pr-token.outputs.token }}');
    expect(workflow).toContain('sign-commits: true');
    expect(workflow).toContain(
      'add-paths: |\n            package.json\n            package-lock.json\n            cli/package.json\n            extension/vscode/package.json'
    );
    expect(workflow).toContain('Merge release candidate through bot bypass');
    expect(workflow).toContain('gh pr merge --squash --admin "$PR_URL"');
    expect(workflow).not.toContain('workflow_run:');
    expect(workflow).not.toContain('gh pr merge --auto');
    expect(workflow).toContain("github.event.pull_request.user.login == 'restura-bot[bot]'");
    expect(workflow).not.toContain('git push origin HEAD:main');
  });

  it('publishes only the merged release-bot candidate commit with matching root and CLI versions', () => {
    expect(workflow).toContain('pull_request:\n    branches: [main]\n    types: [closed]');
    expect(workflow).toContain("github.event.pull_request.head.ref == 'release/prepare'");
    expect(workflow).toContain('github.event.pull_request.merge_commit_sha');
    expect(workflow).toContain(
      "ref: ${{ github.event_name == 'pull_request' && github.event.pull_request.merge_commit_sha || github.sha }}"
    );
    expect(workflow).toContain('CLI_VERSION');
    expect(workflow).toContain('Root package version');
    expect(workflow).not.toContain('recover_stable_release_sha');
    expect(workflow).not.toContain('publish_existing_stable');
  });

  it('requires desktop Sentry secrets before stable releases', () => {
    const preflightBlock = workflow.slice(
      workflow.indexOf('Validate stable release secrets'),
      workflow.indexOf('- uses: actions/checkout@')
    );

    expect(preflightBlock).toContain('SENTRY_DSN');
    expect(preflightBlock).toContain('SENTRY_AUTH_TOKEN');
    expect(preflightBlock).toContain('SENTRY_ORG');
    expect(preflightBlock).toContain('SENTRY_PROJECT');
    expect(preflightBlock).toContain(
      'for name in CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID WORKER_PROXY_TOKEN SENTRY_DSN SENTRY_AUTH_TOKEN SENTRY_ORG SENTRY_PROJECT'
    );
    // restura-cli publishes through npm trusted publishing (OIDC); no npm token
    // is read anywhere in the release workflow.
    expect(workflow).not.toContain('secrets.NPM_TOKEN');
    expect(workflow).not.toContain('NODE_AUTH_TOKEN');
  });

  it('smoke tests Sentry ingest before stable installers publish', () => {
    const smokeBlock = desktopWorkflow.slice(
      desktopWorkflow.indexOf('Smoke test Sentry ingest'),
      desktopWorkflow.indexOf('Install Linux packaging tools')
    );

    expect(smokeBlock).toContain("if: ${{ inputs.is_prerelease == 'false' }}");
    // The caller passes the release job's own prerelease flag through.
    expect(workflow).toContain('is_prerelease: ${{ needs.release.outputs.is_prerelease }}');
    expect(smokeBlock).toContain('SENTRY_DSN: ${{ secrets.SENTRY_DSN }}');
    expect(smokeBlock).toContain('npm run sentry:smoke');
  });

  it('keeps the smoke event out of the production environment', () => {
    const script = readFileSync(resolve(process.cwd(), 'scripts/sentry-smoke.mjs'), 'utf8');

    expect(script).toContain("environment: 'ci-smoke'");
    expect(script).not.toContain("environment: 'production'");
  });

  it('builds installers without a release write token and uploads them from a job with no npm', () => {
    const jobBlock = (job: string) => {
      const start = desktopWorkflow.indexOf(`\n  ${job}:`);
      const next = desktopWorkflow.slice(start + 1).search(/\n {2}[A-Za-z0-9_-]+:\s*\n/);
      return next === -1
        ? desktopWorkflow.slice(start)
        : desktopWorkflow.slice(start, start + 1 + next);
    };
    const build = jobBlock('desktop');
    const upload = jobBlock('upload-desktop');

    // The build legs run npm and hold signing secrets, so they get no write token
    // and electron-builder never publishes.
    expect(build).toMatch(/^ {4}permissions:\n(?: {6}#.*\n)* {6}contents: read$/m);
    expect(build).not.toContain('GH_TOKEN');
    expect(build).not.toContain('PUBLISH_FOR_PULL_REQUEST');
    const pkg = JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    for (const script of ['electron:publish', 'electron:publish:prerelease']) {
      expect(pkg.scripts[script], script).toContain('electron-builder --publish never');
      expect(pkg.scripts[script], script).not.toContain('--publish always');
    }

    // The upload job holds the write token, checks the update files against
    // the attested artifacts, and runs no checkout or npm.
    expect(upload).toMatch(/^ {4}needs: \[desktop, attest-desktop\]$/m);
    expect(upload).toContain('contents: write');
    expect(upload).not.toContain('actions/checkout@');
    expect(upload).not.toMatch(/\bnpm (ci|install|run|rebuild|exec)\b|\bnpx /);
    expect(upload).not.toMatch(/^\s+pattern:/m);
    for (const os of ['macOS', 'Windows', 'Linux']) {
      expect(upload).toContain(`name: installers-${os}`);
    }
    expect(upload).toContain('SHA-512 of');
    expect(upload).toContain('gh release upload "$ACTUAL_TAG" upload/*');
  });

  it('signs only for the trusted merged release candidate', () => {
    // A called workflow sees the caller's `github` context, so the predicate
    // still reads the merged release PR.
    const signingPredicate = workflowExpressionFor(desktopWorkflow, 'CSC_FOR_PULL_REQUEST');

    expect(signingPredicate).toContain("github.event_name == 'pull_request'");
    expect(signingPredicate).toContain('github.event.pull_request.merged');
    expect(signingPredicate).toContain("github.event.pull_request.base.ref == 'main'");
    expect(signingPredicate).toContain("github.event.pull_request.head.ref == 'release/prepare'");
    expect(signingPredicate).toContain(
      "github.event.pull_request.user.login == 'restura-bot[bot]'"
    );
    expect(signingPredicate).toContain(
      'github.event.pull_request.head.repo.full_name == github.repository'
    );
  });

  it('requires Developer ID signing for stable macOS installers', () => {
    const desktopPublishBlock = desktopWorkflow.slice(
      desktopWorkflow.indexOf('- name: Build + sign installers'),
      desktopWorkflow.indexOf('- name: Attest installer provenance')
    );

    expect(desktopPublishBlock).toContain(
      "RESTURA_REQUIRE_SIGNED_MAC: ${{ runner.os == 'macOS' && inputs.is_prerelease == 'false' }}"
    );
  });

  it('verifies the packaged stable macOS updater artifact before attestation', () => {
    const buildIndex = desktopWorkflow.indexOf('- name: Build + sign installers');
    const verifyIndex = desktopWorkflow.indexOf('- name: Verify signed macOS release artifacts');
    const attestIndex = desktopWorkflow.indexOf('- name: Attest installer provenance');

    expect(buildIndex).toBeGreaterThan(-1);
    expect(verifyIndex).toBeGreaterThan(buildIndex);
    expect(attestIndex).toBeGreaterThan(verifyIndex);

    const verificationBlock = desktopWorkflow.slice(verifyIndex, attestIndex);
    expect(verificationBlock).toContain(
      "if: ${{ runner.os == 'macOS' && inputs.is_prerelease == 'false' }}"
    );
    expect(verificationBlock).toContain('set -euo pipefail');
    expect(verificationBlock).toContain('test -s "$ZIP"');
    expect(verificationBlock).toContain('test -s "$DMG"');
    expect(verificationBlock).toContain('ditto -x -k "$ZIP" "$WORK_DIR"');
    expect(verificationBlock).toContain('node scripts/verify-electron-signature.mjs');
    expect(verificationBlock).toContain('--require-developer-id');
    expect(verificationBlock).toContain('--team-id "$APPLE_TEAM_ID"');
    expect(verificationBlock).toContain('--bundle-id "com.dipjyotimetia.restura"');
    expect(verificationBlock).toContain('xcrun stapler validate "$WORK_DIR/Restura.app"');

    expect(workflow).toContain("needs.desktop.result == 'success'");
  });

  it('publishes npm, Docker, and web only after desktop installers succeed', () => {
    const needsOf = (job: string, source = workflow) => {
      const block = source.slice(source.indexOf(`\n  ${job}:`));
      return block.match(/^ {4}needs: \[([^\]]+)\]/m)?.[1];
    };
    const ifOf = (job: string) => {
      const block = workflow.slice(workflow.indexOf(`\n  ${job}:`));
      return block.match(/^ {4}if: (.+)$/m)?.[1] ?? '';
    };
    // Nothing irreversible ships before the installers are signed AND attested:
    // `desktop` calls release-desktop.yml, whose result covers attest-desktop.
    expect(workflow).toContain('uses: ./.github/workflows/release-desktop.yml');
    for (const job of ['build-cli', 'publish-docker']) {
      expect(needsOf(job), `${job} needs`).toBe('release, desktop');
    }
    // A Docker failure must leave nothing on npm (the retry path refuses once
    // the CLI version is published): web waits for Docker, and the npm publish
    // goes last, after both. publish-docker is opt-in, so skipped is allowed.
    expect(needsOf('deploy-web')).toBe('release, desktop, publish-docker');
    // publish-cli only ever publishes the tarball build-cli packed.
    expect(needsOf('publish-cli')).toBe('release, build-cli, publish-docker, deploy-web');
    for (const job of ['deploy-web', 'publish-cli']) {
      expect(ifOf(job), `${job} if`).toContain('!cancelled()');
      expect(ifOf(job), `${job} if`).toContain(
        "(needs.publish-docker.result == 'success' || needs.publish-docker.result == 'skipped')"
      );
    }
    expect(ifOf('publish-cli')).toContain("needs.deploy-web.result == 'success'");
    expect(ifOf('publish-cli')).toContain("needs.build-cli.result == 'success'");
    expect(needsOf('attest-desktop', desktopWorkflow)).toBe('desktop');
    expect(needsOf('attest-image', dockerWorkflow)).toBe('publish-docker');
    expect(workflow).not.toContain('repair_release_tag');
    expect(workflow).not.toContain('is_repair');
  });

  it('keeps unrelated closed PRs out of the release concurrency group', () => {
    const group = workflow.match(/^concurrency:\n(?: {2}#.*\n)* {2}group: (.+)$/m)?.[1] ?? '';
    // GitHub keeps one pending run per group: a shared static group would let
    // any closed PR replace a queued release.
    expect(group).toContain("'release-main'");
    expect(group).toContain("github.event.pull_request.head.ref == 'release/prepare'");
    expect(group).toContain("github.event.pull_request.user.login == 'restura-bot[bot]'");
    expect(group).toContain('github.run_id');
    expect(workflow).toMatch(/^ {2}cancel-in-progress: false$/m);
  });

  it('retries only unpublished stable releases from main HEAD', () => {
    expect(workflow).toContain('retry_release_tag:');
    const retryBlock = workflow.slice(
      workflow.indexOf('- name: Clear unpublished release for retry'),
      workflow.indexOf('- name: Validate tag does not exist')
    );
    expect(retryBlock).toContain("if: ${{ inputs.retry_release_tag != '' }}");
    expect(retryBlock).toContain('npm view "${CLI_NAME}@${ACTUAL_TAG#v}" version');
    expect(retryBlock).toContain('--json isDraft --jq .isDraft');
    expect(retryBlock).toContain('gh release delete "$ACTUAL_TAG" --cleanup-tag --yes');
    expect(workflow).toContain("does not match main's package.json version");
  });

  it('computes release versions from package.json instead of a tag-scanning action', () => {
    expect(workflow).not.toContain('anothrNick');
    expect(workflow).toContain('node scripts/release-version.mjs next "$RELEASE_BUMP"');
    expect(workflow).toContain(
      'node scripts/release-version.mjs next "$RELEASE_BUMP" "$PRERELEASE_IDENTIFIER"'
    );
  });

  it('reuses dispatch validation only for a version-only merged candidate', () => {
    expect(workflow).toContain('<!-- restura:validated_sha=${{ github.sha }} -->');
    const reuseBlock = workflow.slice(
      workflow.indexOf('- name: Reuse dispatch validation'),
      workflow.indexOf('- name: Validate application')
    );
    expect(reuseBlock).toContain("if: ${{ github.event_name == 'pull_request' }}");
    expect(reuseBlock).toContain('git merge-base --is-ancestor "$VALIDATED_SHA" origin/main');
    expect(reuseBlock).toContain('node scripts/release-version.mjs version-only-diff "$VERSION"');
    expect(reuseBlock).toContain("echo 'skip=false'");
    const validateBlock = workflow.slice(
      workflow.indexOf('- name: Validate application'),
      workflow.indexOf('  prepare-stable:')
    );
    expect(validateBlock).toContain("if: ${{ steps.reuse.outputs.skip != 'true' }}");
    expect(validateBlock).toContain('run: npm run validate');
  });

  it('generates release SBOMs with the npm 12-compatible CycloneDX CLI', () => {
    const sbomBlock = workflow.slice(
      workflow.indexOf('- name: Generate CycloneDX SBOM'),
      workflow.indexOf('- name: Create GitHub release')
    );

    // Lockfile-pinned generator, installed without install scripts — never a
    // floating `npx` download in a job that holds a contents:write token.
    expect(sbomBlock).toContain('npm ci --prefix .github/tools/cyclonedx --ignore-scripts');
    expect(sbomBlock).not.toMatch(/^\s*npx /m);
    expect(sbomBlock.match(/"\$CYCLONEDX" --package-lock-only --omit dev/g) ?? []).toHaveLength(2);
    const tool = JSON.parse(
      readFileSync(resolve(process.cwd(), '.github/tools/cyclonedx/package.json'), 'utf8')
    ) as { dependencies: Record<string, string> };
    // 7.x drops the bundled xmlbuilder2 path; pin a major that still works with
    // npm 12 and keep xmlbuilder2 explicit so --output-format XML succeeds.
    expect(tool.dependencies['@cyclonedx/cyclonedx-npm']).toMatch(/^7\.\d+\.\d+$/);
    expect(tool.dependencies.xmlbuilder2).toMatch(/^4\.\d+\.\d+$/);
  });
});
