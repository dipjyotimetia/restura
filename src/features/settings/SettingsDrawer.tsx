'use client';

import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type * as React from 'react';
import { useEffect, useRef, useState } from 'react';
import { CaptureBridgeCard } from '@/components/shared/CaptureBridgeCard';
import { DESKTOP_RELEASES_URL } from '@/components/shared/WebNativeDownloadBanner';
import { ReturnFocusDialogContent } from '@/components/ui/returnFocus';
import { openCookieManager } from '@/features/http/lib/openCookieManager';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { lazyComponent } from '@/lib/shared/lazyComponent';
import { isElectron, isMac } from '@/lib/shared/platform';
import { shortcutSheet } from '@/lib/shared/shortcuts';
import { cn } from '@/lib/shared/utils';
import { SETTINGS_SECTIONS, SettingsNavigation } from './components/SettingsNavigation';
import { SectionHeader } from './components/SettingsSectionPrimitives';
import { AboutSection } from './sections/AboutSection';
import { AppearanceSection } from './sections/AppearanceSection';
import { CertificatesSection } from './sections/CertificatesSection';
import { DataSection } from './sections/DataSection';
import { GeneralSection } from './sections/GeneralSection';
import { JudgeSettingsSection } from './sections/JudgeSettingsSection';
import { ProxySection, RequestsSection } from './sections/NetworkSections';
import { SecretsSection, SecuritySection } from './sections/SecuritySections';
import { ShortcutsSection } from './sections/ShortcutsSection';
import { UpdatesSection } from './sections/UpdatesSection';
import type { SectionId, SettingsDrawerProps } from './types';

export type { SectionId, SettingsDrawerProps } from './types';

const McpServerSection = lazyComponent(async () => {
  const m = await import('./sections/McpServerSection');
  return { default: m.McpServerSection };
});

const ProviderSettings = lazyComponent(async () => {
  const m = await import('@/features/ai/components/ProviderSettings');
  const Comp: React.ComponentType<object> = m.ProviderSettings;
  return { default: Comp };
});

// Rendered from the shared shortcut registry so the sheet always matches the
// real bindings for this platform (⌘ vs Ctrl, desktop vs web keys).
const SHORTCUT_GROUPS = shortcutSheet(isElectron(), isMac());

export default function SettingsDrawer({
  open,
  onOpenChange,
  initialSection = 'general',
  onSectionChange,
}: SettingsDrawerProps) {
  const [activeSection, setActiveSection] = useState<SectionId>(initialSection);
  const filterRef = useRef<HTMLInputElement>(null);
  const pickerRef = useRef<HTMLSelectElement>(null);

  // Reset to the requested initial section whenever the drawer reopens.
  useEffect(() => {
    if (open) setActiveSection(initialSection);
  }, [open, initialSection]);

  const pickSection = (section: SectionId) => {
    setActiveSection(section);
    onSectionChange?.(section);
  };
  const definition = SETTINGS_SECTIONS.find(({ id }) => id === activeSection);
  const needsDesktop = definition?.needs !== undefined && !hasCapability(definition.needs);

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          className={cn(
            'fixed inset-0 z-50 bg-scrim',
            'data-[state=open]:animate-in data-[state=closed]:animate-out',
            'data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0'
          )}
        />
        <ReturnFocusDialogContent
          aria-label="Settings"
          aria-describedby={undefined}
          className={cn(
            'fixed inset-y-2 right-2 z-50 flex flex-col overflow-hidden',
            'w-[760px] max-w-[calc(100vw-16px)] rounded-sp-window sp-overlay',
            'outline-none'
          )}
          style={{
            animation: open ? 'sp-drawer-in .2s cubic-bezier(.2,.7,.3,1)' : undefined,
          }}
          // Land on the settings filter (or the narrow-screen section picker),
          // not on the close button, the first tabbable control. A focus()
          // on the hidden one is a no-op in browsers, so the visible one wins.
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            filterRef.current?.focus();
            if (document.activeElement !== filterRef.current) pickerRef.current?.focus();
          }}
        >
          <DialogPrimitive.Title className="sr-only">Settings</DialogPrimitive.Title>

          {/* Header */}
          <div className="flex items-center justify-between px-5 h-14 short:h-11 max-sm:px-4 border-b border-sp-line shrink-0">
            <span className="text-sp-16 font-semibold text-sp-text">Settings</span>
            <DialogPrimitive.Close
              aria-label="Close settings"
              className={cn(
                'inline-flex items-center justify-center size-7 rounded-sp-btn',
                'text-sp-muted hover:text-sp-text hover:bg-sp-hover',
                'focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent',
                'transition-colors'
              )}
            >
              <X size={14} aria-hidden="true" />
            </DialogPrimitive.Close>
          </div>

          {/* Body */}
          <div className="flex flex-1 min-h-0 max-sm:flex-col">
            <SettingsNavigation
              activeSection={activeSection}
              onSectionChange={pickSection}
              filterRef={filterRef}
              pickerRef={pickerRef}
            />

            {/* Section content */}
            <div className="flex-1 overflow-y-auto px-7 py-6 max-sm:px-4 max-sm:py-5">
              {activeSection === 'general' && <GeneralSection />}
              {activeSection === 'appearance' && <AppearanceSection />}
              {activeSection === 'requests' && (
                <RequestsSection
                  onManageCookies={() => {
                    // The cookies dialog replaces this one instead of covering it.
                    onOpenChange(false);
                    openCookieManager();
                  }}
                />
              )}
              {activeSection === 'proxy' && <ProxySection />}
              {activeSection === 'certificates' && <CertificatesSection />}
              {activeSection === 'security' && <SecuritySection />}
              {needsDesktop && definition && <DesktopAppNeeded title={definition.label} />}
              {activeSection === 'secrets' && !needsDesktop && <SecretsSection />}
              {activeSection === 'ai' && !needsDesktop && (
                <>
                  <ProviderSettings />
                  <JudgeSettingsSection />
                </>
              )}
              {activeSection === 'mcp' && !needsDesktop && <McpServerSection />}
              {activeSection === 'data' && (
                <>
                  <DataSection />
                  <CaptureBridgeCard />
                </>
              )}
              {activeSection === 'updates' && <UpdatesSection />}
              {activeSection === 'shortcuts' && <ShortcutsSection groups={SHORTCUT_GROUPS} />}
              {activeSection === 'about' && <AboutSection />}
            </div>
          </div>
        </ReturnFocusDialogContent>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** A link can open a section that this platform does not have. */
function DesktopAppNeeded({ title }: { title: string }) {
  return (
    <>
      <SectionHeader title={title} />
      <p className="mt-4 text-sp-13 text-sp-muted">
        This needs the Restura desktop app.{' '}
        <a
          href={DESKTOP_RELEASES_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="text-sp-accent underline underline-offset-2"
        >
          Download desktop app
        </a>
      </p>
    </>
  );
}
