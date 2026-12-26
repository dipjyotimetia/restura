import type { ReactNode } from 'react';
import ResizableLayout from '@/components/shared/ResizableLayout';
import { Label } from '@/components/ui/label';
import { Floater, HelpTip, ToggleField } from '@/components/ui/spatial';
import { cn } from '@/lib/shared/utils';
import { useSettingsStore } from '@/store/useSettingsStore';

const DEFAULT_SPLIT = 40;

/**
 * Streaming clients' layout: connection settings above, the live log below,
 * with a draggable divider whose position is persisted. Always stacked — the
 * settings pane is short, so side by side would waste it. `config` is null
 * while Options is closed.
 */
export function StreamSplit({ config, log }: { config: ReactNode; log: ReactNode }) {
  const split = useSettingsStore((s) => s.settings.streamSplit);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  if (!config) return <>{log}</>;
  return (
    // Takes what the address bar leaves; the layout itself asks for full height.
    <div className="min-h-0 flex-1 short:min-h-[640px] short:shrink-0">
      <ResizableLayout
        orientation="vertical"
        gutter
        defaultSplit={DEFAULT_SPLIT}
        split={split ?? DEFAULT_SPLIT}
        onSplitChange={(streamSplit) => updateSettings({ streamSplit })}
        minSplit={15}
        maxSplit={75}
      >
        <div className="h-full pb-[calc(var(--spacing-pane)/2)]">{config}</div>
        <div className="flex h-full flex-col pt-[calc(var(--spacing-pane)/2)]">{log}</div>
      </ResizableLayout>
    </div>
  );
}

/**
 * The log (with the selected row beside it, when there is one) over the compose
 * box. Below ~900px of available width the selected row moves under the log: a
 * container query, because the sidebar takes space too.
 */
export function StreamPanes({
  log,
  detail,
  compose,
  logShare = 64,
}: {
  log: ReactNode;
  /** A `LogDetail`, or null while no row is selected. */
  detail: ReactNode;
  /** Left out by a stream that only receives. */
  compose?: ReactNode;
  /** Percent of the height the log starts with. */
  logShare?: number;
}) {
  const rows = (
    <div className="@container flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-pane @min-[900px]:flex-row">
        {log}
        {detail}
      </div>
    </div>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col short:min-h-[420px] short:shrink-0">
      {compose ? (
        <ResizableLayout
          orientation="vertical"
          gutter
          defaultSplit={logShare}
          minSplit={25}
          maxSplit={85}
        >
          <div className="flex h-full flex-col pb-[calc(var(--spacing-pane)/2)]">{rows}</div>
          <div className="h-full pt-[calc(var(--spacing-pane)/2)]">{compose}</div>
        </ResizableLayout>
      ) : (
        rows
      )}
    </div>
  );
}

/** Everything that shapes the connection, in one pane behind "Options". */
export function OptionsPane({ children }: { children: ReactNode }) {
  return (
    <Floater
      role="region"
      aria-label="Connection options"
      radius="panel"
      className="flex h-full flex-col gap-5 overflow-auto p-4"
    >
      {children}
    </Floater>
  );
}

export function OptionSection({
  title,
  aside,
  children,
}: {
  title: string;
  /** Beside the title: a help tip, a badge or a switch. */
  aside?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="space-y-2">
      <div className="flex min-h-5 items-center gap-1">
        <h3 className="sp-label">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** One label over one control. `htmlFor` names the control. */
export function OptionField({
  label,
  htmlFor,
  help,
  className,
  children,
}: {
  label: string;
  htmlFor: string;
  help?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn('min-w-0 space-y-1', className)}>
      <div className="flex h-5 items-center gap-1">
        <Label htmlFor={htmlFor} className="truncate sp-label">
          {label}
        </Label>
        {help && <HelpTip label={label}>{help}</HelpTip>}
      </div>
      {children}
    </div>
  );
}

/** Fields side by side, as many as fit. */
export const OPTION_GRID =
  'grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] items-end gap-x-3 gap-y-2';

export function OptionToggle({
  label,
  checked,
  onChange,
  disabled,
  help,
  children,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  help?: ReactNode;
  /** After the label: a badge, or the value the switch depends on. */
  children?: ReactNode;
}) {
  return (
    <div className="flex min-h-7 items-center gap-2 text-sp-12 text-sp-text">
      {/* biome-ignore lint/a11y/noLabelWithoutControl: the switch is a button inside ToggleField */}
      <label className="flex items-center gap-2">
        <ToggleField
          size="sm"
          checked={checked}
          onChange={onChange}
          {...(disabled !== undefined ? { disabled } : {})}
          ariaLabel={label}
        />
        {label}
      </label>
      {help && <HelpTip label={label}>{help}</HelpTip>}
      {children}
    </div>
  );
}
