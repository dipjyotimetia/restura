import type { ReactNode } from 'react';
import { Logo } from '@/components/shared/Logo';
import { DESKTOP_RELEASES_URL } from '@/components/shared/WebNativeDownloadBanner';
import { isElectron } from '@/lib/shared/platform';
import { GithubMark } from '../components/GithubMark';
import { SectionHeader } from '../components/SettingsSectionPrimitives';

export function AboutSection() {
  const version = import.meta.env.VITE_APP_VERSION || '0.0.0';

  return (
    <>
      <SectionHeader title="About" />
      <div className="mt-6 flex items-center gap-4">
        <Logo size={48} />
        <div>
          <div className="text-sp-22 font-semibold leading-tight text-sp-text">Restura</div>
          <div className="text-sp-13 text-sp-muted">Version {version}</div>
        </div>
      </div>
      <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-2">
        {!isElectron() && <AboutLink href={DESKTOP_RELEASES_URL}>Download desktop app</AboutLink>}
        <AboutLink href="https://docs.restura.dev">Documentation</AboutLink>
        <AboutLink href="https://restura.dev/privacy">Privacy policy</AboutLink>
        <AboutLink href="https://github.com/dipjyotimetia/restura">
          <GithubMark size={14} />
          GitHub
        </AboutLink>
      </div>
    </>
  );
}

function AboutLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className="inline-flex items-center gap-1.5 rounded-sp-chip text-sp-13 text-sp-accent underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
    >
      {children}
    </a>
  );
}
