'use client';

import * as DialogPrimitive from '@radix-ui/react-dialog';
import { RotateCcw, X } from 'lucide-react';
import { useTheme } from 'next-themes';
import type * as React from 'react';
import { useEffect, useRef, useState } from 'react';
import { CaptureBridgeCard } from '@/components/shared/CaptureBridgeCard';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { Logo } from '@/components/shared/Logo';
import { DESKTOP_RELEASES_URL } from '@/components/shared/WebNativeDownloadBanner';
import { ReturnFocusDialogContent } from '@/components/ui/returnFocus';
import { Floater } from '@/components/ui/spatial';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { lazyComponent } from '@/lib/shared/lazyComponent';
import { isElectron, isMac } from '@/lib/shared/platform';
import { shortcutSheet } from '@/lib/shared/shortcuts';
import { cn } from '@/lib/shared/utils';
import { useSettingsStore } from '@/store/useSettingsStore';
import { SettingsNavigation } from './components/SettingsNavigation';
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
}: SettingsDrawerProps) {
  const [activeSection, setActiveSection] = useState<SectionId>(initialSection);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const resetSettings = useSettingsStore((s) => s.resetSettings);
  const { setTheme } = useTheme();
  const filterRef = useRef<HTMLInputElement>(null);
  const pickerRef = useRef<HTMLSelectElement>(null);

  // Reset to the requested initial section whenever the drawer reopens.
  useEffect(() => {
    if (open) setActiveSection(initialSection);
  }, [open, initialSection]);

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
          className={cn(
            'fixed inset-y-2 right-2 z-50 flex flex-col overflow-hidden',
            'w-[760px] max-w-[calc(100vw-16px)] rounded-sp-window sp-overlay',
            'outline-none'
          )}
          style={{
            animation: open ? 'sp-drawer-in .2s cubic-bezier(.2,.7,.3,1)' : undefined,
          }}
          // Land on the settings filter (or the narrow-screen section picker),
          // not on "Reset to defaults", the first tabbable control. A focus()
          // on the hidden one is a no-op in browsers, so the visible one wins.
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            filterRef.current?.focus();
            if (document.activeElement !== filterRef.current) pickerRef.current?.focus();
          }}
        >
          <DialogPrimitive.Title className="sr-only">Settings</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">
            Configure Restura preferences
          </DialogPrimitive.Description>

          {/* Header */}
          <div className="flex items-center justify-between px-5 h-14 short:h-11 max-sm:px-4 border-b border-sp-line shrink-0">
            <div className="flex items-center gap-2.5">
              <Logo size={22} />
              <span className="text-sp-16 font-semibold text-sp-text">Settings</span>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setConfirmResetOpen(true)}
                className={cn(
                  'inline-flex items-center gap-1.5 h-control-md px-2.5 rounded-sp-btn',
                  'text-sp-12 text-sp-muted hover:text-sp-text hover:bg-sp-hover',
                  'focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent',
                  'transition-colors'
                )}
              >
                <RotateCcw size={13} aria-hidden="true" />
                Reset to defaults
              </button>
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
          </div>

          {/* Body */}
          <div className="flex flex-1 min-h-0 max-sm:flex-col">
            <SettingsNavigation
              activeSection={activeSection}
              onSectionChange={setActiveSection}
              filterRef={filterRef}
              pickerRef={pickerRef}
            />

            {/* Section content */}
            <div className="flex-1 overflow-y-auto px-7 py-6 max-sm:px-4 max-sm:py-5">
              {activeSection === 'general' && <GeneralSection />}
              {activeSection === 'appearance' && <AppearanceSection />}
              {activeSection === 'requests' && <RequestsSection />}
              {activeSection === 'proxy' && <ProxySection />}
              {activeSection === 'certificates' && <CertificatesSection />}
              {activeSection === 'security' && <SecuritySection />}
              {activeSection === 'secrets' && <SecretsSection />}
              {activeSection === 'ai' && hasCapability('ai.basic') && (
                <>
                  <ProviderSettings />
                  <JudgeSettingsSection />
                </>
              )}
              {activeSection === 'ai' && !hasCapability('ai.basic') && (
                <Floater radius="window" className="p-4 text-sp-12-5 text-sp-muted">
                  AI features are available in the desktop app only.{' '}
                  <a
                    href={DESKTOP_RELEASES_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-sp-accent underline underline-offset-2"
                  >
                    Download the desktop app
                  </a>
                </Floater>
              )}
              {activeSection === 'mcp' && <McpServerSection />}
              {activeSection === 'data' && (
                <>
                  <DataSection />
                  <div className="mt-5">
                    <CaptureBridgeCard />
                  </div>
                </>
              )}
              {activeSection === 'updates' && <UpdatesSection />}
              {activeSection === 'shortcuts' && <ShortcutsSection groups={SHORTCUT_GROUPS} />}
              {activeSection === 'about' && <AboutSection />}
            </div>
          </div>
          <ConfirmDialog
            open={confirmResetOpen}
            onOpenChange={setConfirmResetOpen}
            title="Reset all settings?"
            description="Every preference returns to its default, except whether crash and error reports are sent and how many history items are kept. Collections, environments, history and secrets are not affected."
            confirmText="Reset"
            variant="destructive"
            onConfirm={() => {
              resetSettings();
              // next-themes keeps the theme on its own; the setting alone changes nothing.
              setTheme(useSettingsStore.getState().settings.theme);
            }}
          />
        </ReturnFocusDialogContent>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/* -------------------------------------------------------------------------- */
/*  Section helpers                                                            */
/* -------------------------------------------------------------------------- */

/*  Semantic-assertion judge (rs.judge)                                        */
/* -------------------------------------------------------------------------- */

/*  Data                                                                       */
/* -------------------------------------------------------------------------- */

/** Pill button matching the drawer's other inline actions. */
