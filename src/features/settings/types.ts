import type { LucideIcon } from 'lucide-react';
import type { CapabilityName } from '@/lib/shared/capabilities';

export type SectionId =
  | 'general'
  | 'appearance'
  | 'requests'
  | 'proxy'
  | 'certificates'
  | 'security'
  | 'secrets'
  | 'ai'
  | 'mcp'
  | 'data'
  | 'updates'
  | 'shortcuts'
  | 'about';

export interface SettingsDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Optional section to land on when the drawer opens. Defaults to 'general'.
   * Used by Cmd+/ → 'shortcuts'.
   */
  initialSection?: SectionId;
  /** Called when the user picks a section, so the caller can keep it in the URL. */
  onSectionChange?: (section: SectionId) => void;
}

export interface SettingsSectionDefinition {
  id: SectionId;
  label: string;
  icon: LucideIcon;
  /** Nothing in the section works without this, so web leaves it out of the list. */
  needs?: CapabilityName;
}
