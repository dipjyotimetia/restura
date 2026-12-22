import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Floater } from '@/components/ui/spatial';

interface SectionHeaderProps {
  /**
   * Not drawn: the settings nav beside the header already shows the section's
   * icon. Kept so section call sites stay unchanged.
   */
  icon?: LucideIcon;
  title: string;
  description: ReactNode;
}

export function SectionHeader({ title, description }: SectionHeaderProps) {
  return (
    <div className="mb-6">
      <h1 className="text-sp-16 font-semibold text-sp-text leading-tight">{title}</h1>
      <p className="text-sp-12-5 text-sp-muted mt-1">{description}</p>
    </div>
  );
}

export function SectionLabel({ children }: { children: ReactNode }) {
  return <div className="sp-label mt-6 mb-2">{children}</div>;
}

interface FieldGroupProps {
  label: ReactNode;
  children: ReactNode;
  /** One line under the group label, e.g. what the settings are used by. */
  description?: ReactNode;
}

/** Frames a labelled cluster of settings fields as one visual group. */
export function FieldGroup({ label, description, children }: FieldGroupProps) {
  return (
    <section className="mt-5 first:mt-0">
      <SectionLabel>{label}</SectionLabel>
      {description && <p className="-mt-1 mb-2 text-sp-11-5 text-sp-muted">{description}</p>}
      <Floater radius="window" elevation="float" className="px-4 divide-y divide-sp-line">
        {children}
      </Floater>
    </section>
  );
}

interface FieldRowProps {
  label: ReactNode;
  hint?: ReactNode;
  control: ReactNode;
}

export function FieldRow({ label, hint, control }: FieldRowProps) {
  return (
    <div className="flex items-center gap-4 py-3 max-sm:flex-wrap max-sm:gap-y-2">
      <div className="min-w-0 flex-1 max-sm:basis-[200px]">
        <div className="text-sp-13 font-medium text-sp-text">{label}</div>
        {hint && <div className="text-sp-11-5 text-sp-muted mt-0.5">{hint}</div>}
      </div>
      <div className="ml-auto">{control}</div>
    </div>
  );
}
