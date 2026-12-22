'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';

const LINKS = [
  { href: '/', label: 'Genie' },
  { href: '/profile', label: 'Profile' },
  { href: '/connect', label: 'Connect' },
];

export function NavLinks() {
  const pathname = usePathname();
  return (
    <nav className="flex items-center gap-1 text-sm">
      {LINKS.map((l) => (
        <Link
          key={l.href}
          href={l.href}
          className={cn(
            'rounded-[var(--radius)] px-3 py-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground',
            pathname === l.href && 'bg-muted text-foreground',
          )}
        >
          {l.label}
        </Link>
      ))}
    </nav>
  );
}
