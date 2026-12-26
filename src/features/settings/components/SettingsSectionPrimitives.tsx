import type { ReactNode } from 'react';
import { DesktopOnlyBadge } from '@/components/shared/DesktopOnlyBadge';
import { HelpTip } from '@/components/ui/spatial';
import { cn } from '@/lib/shared/utils';

interface SectionHeaderProps {
  title: string;
  /** Why the whole section needs the desktop app; shows one badge on web. */
  desktopOnly?: string;
}

export function SectionHeader({ title, desktopOnly }: SectionHeaderProps) {
  return (
    <div className="flex min-h-5 items-center">
      <h1 className="text-sp-16 font-semibold text-sp-text leading-tight">{title}</h1>
      {desktopOnly && <DesktopOnlyBadge title={desktopOnly} />}
    </div>
  );
}

interface FieldGroupProps {
  /** Left out where the section title or the only row already says it. */
  label?: string;
  help?: ReactNode;
  /** Why the whole group needs the desktop app; shows one badge on web. */
  desktopOnly?: string;
  children: ReactNode;
}

/** A cluster of settings: its label, then its rows with a hairline between them. */
export function FieldGroup({ label, help, desktopOnly, children }: FieldGroupProps) {
  return (
    <section className="mt-8 first-of-type:mt-4">
      {label && (
        <div className="flex min-h-5 items-center gap-1">
          <h2 data-setting-title className="text-sp-13 font-semibold text-sp-text">
            {label}
          </h2>
          {help && <HelpTip label={label}>{help}</HelpTip>}
          {desktopOnly && <DesktopOnlyBadge title={desktopOnly} />}
        </div>
      )}
      <div className="divide-y divide-sp-line">{children}</div>
    </section>
  );
}

interface FieldRowProps {
  label: string;
  /** An explanation the user can do without, behind a "?" beside the label. */
  help?: ReactNode;
  /** An error, a warning or a result: it has to stay in view. */
  note?: ReactNode;
  desktopOnly?: string;
  /** Id of the text field in `control`, when that field has no name of its own. */
  htmlFor?: string;
  control: ReactNode;
  /** Put a wide control under its label instead of squeezing the label. */
  stacked?: boolean;
}

export function FieldRow({
  label,
  help,
  note,
  desktopOnly,
  htmlFor,
  control,
  stacked,
}: FieldRowProps) {
  const Title = htmlFor ? 'label' : 'div';
  return (
    <div
      className={cn(
        'py-3',
        stacked ? 'space-y-2.5' : 'flex items-center gap-4 max-sm:flex-wrap max-sm:gap-y-2'
      )}
    >
      <div className={cn('min-w-0', !stacked && 'flex-1 max-sm:basis-[200px]')}>
        <div className="flex min-h-5 items-center gap-1">
          <Title data-setting-title htmlFor={htmlFor} className="text-sp-13 text-sp-text">
            {label}
          </Title>
          {help && <HelpTip label={label}>{help}</HelpTip>}
          {desktopOnly && <DesktopOnlyBadge title={desktopOnly} />}
        </div>
        {note && <div className="mt-0.5 text-sp-12 text-sp-muted">{note}</div>}
      </div>
      <div className={stacked ? 'max-w-full overflow-x-auto' : 'ml-auto'}>{control}</div>
    </div>
  );
}

export function FieldError({ children }: { children: string }) {
  return (
    <span role="alert" className="block text-sp-12 text-danger">
      {children}
    </span>
  );
}

/** Shown while a setting has a value the user should know the consequence of. */
export function FieldWarning({ children }: { children: ReactNode }) {
  return (
    <span role="note" className="block text-sp-12 text-warning">
      {children}
    </span>
  );
}
