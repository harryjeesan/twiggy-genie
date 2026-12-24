import * as React from 'react';
import { cn } from '@/lib/utils';

export const inputClassName =
  'w-full rounded-[var(--radius)] border border-border bg-muted px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-primary/50 disabled:opacity-50 aria-[invalid=true]:border-destructive';

export function Input({ className, ...props }: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(inputClassName, className)} {...props} />;
}

export function Label({ className, ...props }: React.LabelHTMLAttributes<HTMLLabelElement>) {
  return (
    <label className={cn('text-xs font-medium text-muted-foreground', className)} {...props} />
  );
}

export function FieldError({ id, children }: { id?: string; children?: React.ReactNode }) {
  if (!children) return null;
  return (
    <p id={id} className="text-xs text-destructive">
      {children}
    </p>
  );
}

export function FormAlert({
  children,
  variant = 'error',
}: {
  children?: React.ReactNode;
  variant?: 'error' | 'success';
}) {
  if (!children) return null;
  return (
    <div
      role={variant === 'error' ? 'alert' : 'status'}
      className={cn(
        'rounded-[var(--radius)] px-3 py-2 text-sm',
        variant === 'error' ? 'bg-destructive/15 text-destructive' : 'bg-success/15 text-success',
      )}
    >
      {children}
    </div>
  );
}
