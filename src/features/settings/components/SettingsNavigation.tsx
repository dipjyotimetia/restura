import type * as React from 'react';
import { useState } from 'react';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { isKeyPress } from '@/lib/shared/ime';
import { cn } from '@/lib/shared/utils';
import { useSettingsStore } from '@/store/useSettingsStore';
import { filterSettingsSections } from '../lib/settingsSearch';
import type { SectionId, SettingsSectionDefinition } from '../types';

export const SETTINGS_SECTIONS: readonly SettingsSectionDefinition[] = [
  { id: 'general', label: 'General' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'requests', label: 'Requests' },
  { id: 'proxy', label: 'Proxy' },
  { id: 'certificates', label: 'Certificates', needs: 'http.mtls' },
  { id: 'security', label: 'Security' },
  { id: 'secrets', label: 'Keychain secrets', needs: 'storage.osKeychain' },
  { id: 'ai', label: 'AI', needs: 'ai.basic' },
  { id: 'mcp', label: 'MCP server', needs: 'mcp.serverMode' },
  { id: 'data', label: 'Data' },
  { id: 'updates', label: 'Updates' },
  { id: 'shortcuts', label: 'Shortcuts' },
  { id: 'about', label: 'About' },
];

/** Whether a section does anything on this platform. */
export function useSectionWorks(): (section: SettingsSectionDefinition) => boolean {
  // A client certificate that is already stored on web can still be removed there.
  const storedCertificate = useSettingsStore(
    ({ settings }) => !!settings.clientCert || !!settings.clientCertificates?.length
  );
  return ({ id, needs }) =>
    !needs || hasCapability(needs) || (id === 'certificates' && storedCertificate);
}

interface SettingsNavigationProps {
  activeSection: SectionId;
  onSectionChange: (section: SectionId) => void;
  /** The "Filter settings…" field (wide drawer); the drawer focuses it on open. */
  filterRef?: React.Ref<HTMLInputElement>;
  /** The section picker shown instead of the nav on narrow drawers. */
  pickerRef?: React.Ref<HTMLSelectElement>;
}

export function SettingsNavigation({
  activeSection,
  onSectionChange,
  filterRef,
  pickerRef,
}: SettingsNavigationProps) {
  const [query, setQuery] = useState('');
  // A link can still open a section that needs the desktop app, so it is listed while open.
  const works = useSectionWorks();
  const sections = SETTINGS_SECTIONS.filter(
    (section) => section.id === activeSection || works(section)
  );
  const visible = filterSettingsSections(query, sections);
  return (
    <>
      {/* Narrow drawers (< 640px) swap the side nav for a compact picker. */}
      <div className="sm:hidden shrink-0 border-b border-sp-line px-4 py-2">
        <select
          ref={pickerRef}
          aria-label="Settings section"
          value={activeSection}
          onChange={(e) => onSectionChange(e.target.value as SectionId)}
          className="h-9 w-full rounded-sp-btn border border-sp-line bg-sp-field px-2 text-sp-13 text-sp-text outline-none! focus-visible:ring-2 focus-visible:ring-sp-accent"
        >
          {sections.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
      </div>
      <nav
        aria-label="Settings sections"
        className="max-sm:hidden w-[184px] shrink-0 border-r border-sp-line p-3 overflow-y-auto flex flex-col gap-0.5"
      >
        <input
          ref={filterRef}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            // Enter jumps to the first match.
            if (isKeyPress(e, 'Enter') && visible[0]) onSectionChange(visible[0].id);
          }}
          aria-label="Filter settings"
          placeholder="Filter settings…"
          className="mb-2 h-control-lg shrink-0 rounded-sp-btn border border-sp-line bg-sp-field px-2.5 text-sp-12-5 text-sp-text placeholder:text-sp-dim outline-none! focus-visible:border-transparent focus-visible:ring-2 focus-visible:ring-sp-accent"
        />
        {visible.length === 0 && (
          <p className="px-2.5 py-2 text-sp-12 text-sp-muted">No matching settings</p>
        )}
        {visible.map((section) => {
          const isActive = activeSection === section.id;
          return (
            <button
              key={section.id}
              type="button"
              onClick={() => onSectionChange(section.id)}
              aria-current={isActive ? 'page' : undefined}
              className={cn(
                'flex h-control-lg shrink-0 items-center w-full px-2.5 text-left rounded-sp-btn',
                'text-sp-13 font-medium transition-colors',
                'focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent',
                isActive
                  ? 'sp-lozenge text-sp-text'
                  : 'text-sp-muted hover:text-sp-text hover:bg-sp-hover'
              )}
            >
              {section.label}
            </button>
          );
        })}
      </nav>
    </>
  );
}
