import { cn } from '@/lib/shared/utils';
import type { AuthConfig, AuthType } from '@/types';
import { type UnsetAuthChoice, withAuthType, withUnsetAuth } from '../lib/unsetAuthChoice';

export interface AuthTypeGroup {
  label: string;
  options: ReadonlyArray<{ value: AuthType; label: string }>;
}

interface AuthTypePickerProps {
  request: { id: string; auth: AuthConfig };
  groups: ReadonlyArray<AuthTypeGroup>;
  onChange: (auth: AuthConfig) => void;
  /** Accessible name of the picker (e.g. "gRPC authentication type"). */
  ariaLabel: string;
  /** Where "No Auth" and inheriting differ, both are offered; otherwise only "No Auth". */
  unset?: UnsetAuthChoice | undefined;
}

interface PickerButton {
  label: string;
  selected: boolean;
  next: AuthConfig;
}

function buttonsFor(
  option: { value: AuthType; label: string },
  auth: AuthConfig,
  unset: UnsetAuthChoice | undefined
): PickerButton[] {
  const selected = auth.type === option.value;
  if (option.value !== 'none') {
    return [{ label: option.label, selected, next: withAuthType(auth, option.value) }];
  }
  if (!unset) {
    // Written down also when nothing is above it yet: it may be saved into a
    // collection that has an auth, or that gets one later.
    return [{ label: option.label, selected, next: withUnsetAuth(auth, 'no-auth', false) }];
  }
  const button = (label: string, meaning: 'inherit' | 'no-auth'): PickerButton => ({
    label,
    selected: selected && unset.selected === meaning,
    next: withUnsetAuth(auth, meaning, unset.pinInherit),
  });
  return [
    ...(unset.inheritLabel ? [button(unset.inheritLabel, 'inherit')] : []),
    button(option.label, 'no-auth'),
  ];
}

/**
 * The auth-method list for a request's Auth tab: one pressed button per type,
 * grouped. Where a folder / collection supplies auth, "Inherit (…)" and
 * "No Auth" are two buttons, because they send different things.
 */
export function AuthTypePicker({
  request: { auth },
  groups,
  onChange,
  ariaLabel,
  unset,
}: AuthTypePickerProps) {
  return (
    <fieldset
      aria-label={ariaLabel}
      className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0 max-sm:flex-row max-sm:flex-wrap max-sm:gap-x-0.5 max-sm:gap-y-0.5"
    >
      {groups.map((group) => (
        <div key={group.label} className="flex flex-col gap-0.5 max-sm:contents">
          <span className="sp-label px-2 py-1 max-sm:sr-only">{group.label}</span>
          {group.options
            .flatMap((option) => buttonsFor(option, auth, unset))
            .map(({ label, selected, next }) => (
              <button
                key={label}
                type="button"
                onClick={() => onChange(next)}
                className={cn(
                  'text-left px-2 py-1.5 rounded-sp-btn text-sp-12 transition-colors',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent/40',
                  selected
                    ? 'sp-lozenge text-sp-text font-medium'
                    : 'text-sp-muted hover:text-sp-text hover:bg-sp-hover'
                )}
                aria-pressed={selected}
              >
                {label}
              </button>
            ))}
        </div>
      ))}
    </fieldset>
  );
}
