import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';

/**
 * Test double for `@/components/ui/select` that renders a native `<select>`,
 * so tests can use `user.selectOptions`. The trigger's `id` / `aria-label`
 * move onto the `<select>`, keeping `getByLabelText` working.
 *
 *   vi.mock('@/components/ui/select', () => import('./nativeSelectMock'));
 */
interface TriggerProps {
  id?: string;
  'aria-label'?: string;
  children?: ReactNode;
}

export function SelectTrigger(_props: TriggerProps) {
  return null;
}

export function SelectValue() {
  return null;
}

export function SelectContent({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

export function SelectItem({ value, children }: { value: string; children: ReactNode }) {
  return <option value={value}>{children}</option>;
}

export function Select({
  value,
  onValueChange,
  disabled,
  children,
}: {
  value?: string;
  onValueChange?: (value: string) => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  const trigger = Children.toArray(children).find(
    (child): child is ReactElement<TriggerProps> =>
      isValidElement(child) && child.type === SelectTrigger
  );
  return (
    <select
      id={trigger?.props.id}
      aria-label={trigger?.props['aria-label']}
      value={value}
      disabled={disabled}
      onChange={(event) => onValueChange?.(event.target.value)}
    >
      {children}
    </select>
  );
}
