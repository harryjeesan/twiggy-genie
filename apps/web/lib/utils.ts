import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export function formatRupees(amount: number): string {
  return `\u20b9${amount.toLocaleString('en-IN')}`;
}
