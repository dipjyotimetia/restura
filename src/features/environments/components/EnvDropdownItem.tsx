import * as DropdownPrimitive from '@radix-ui/react-dropdown-menu';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/shared/utils';

interface DropdownItemProps {
  icon: LucideIcon;
  destructive?: boolean;
  onSelect: () => void;
  children: ReactNode;
}

/** One item of the environment actions menu. */
export function DropdownItem({ icon: Icon, destructive, onSelect, children }: DropdownItemProps) {
  return (
    <DropdownPrimitive.Item
      // No preventDefault — Radix auto-closes the menu after select. Rename
      // works because the action sets editing=true *before* the close; the
      // header re-renders with the input in edit mode after dismissal.
      onSelect={() => onSelect()}
      className={cn(
        'flex items-center gap-2 h-8 px-2.5 rounded-sp-btn text-sp-12-5 cursor-pointer',
        'outline-none transition-colors',
        destructive
          ? 'text-danger data-[highlighted]:bg-danger/10'
          : 'text-sp-text data-[highlighted]:bg-sp-hover'
      )}
    >
      <Icon size={12} aria-hidden="true" />
      {children}
    </DropdownPrimitive.Item>
  );
}
