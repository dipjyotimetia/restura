import type * as React from 'react';
import { cn } from '@/lib/shared/utils';

export interface TextFieldProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size'> {
  mono?: boolean;
  size?: 'sm' | 'md';
  leadingIcon?: React.ReactNode;
  trailingIcon?: React.ReactNode;
  ref?: React.Ref<HTMLInputElement>;
}

export function TextField({
  mono,
  size = 'md',
  leadingIcon,
  trailingIcon,
  className,
  ref,
  ...props
}: TextFieldProps) {
  return (
    <div
      className={cn(
        'inline-flex items-center gap-2 rounded-sp-btn bg-sp-surface-lo border border-sp-line transition-colors',
        'focus-within:border-sp-line-strong has-[input:focus-visible]:ring-2 has-[input:focus-visible]:ring-sp-accent',
        size === 'sm' ? 'h-7 px-2' : 'h-8 px-2.5',
        className
      )}
    >
      {leadingIcon && <span className="text-sp-dim shrink-0">{leadingIcon}</span>}
      <input
        ref={ref}
        className={cn(
          'min-w-0 flex-1 bg-transparent outline-transparent! text-sp-text placeholder:text-sp-dim',
          mono ? 'font-mono text-sp-12' : 'text-sp-13'
        )}
        {...props}
      />
      {trailingIcon && <span className="text-sp-dim shrink-0">{trailingIcon}</span>}
    </div>
  );
}
TextField.displayName = 'TextField';
