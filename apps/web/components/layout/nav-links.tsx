'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';

// The logo links home (Genie), so it isn't repeated here.
const LINKS = [
  { href: '/profile', label: 'Profile' },
  { href: '/connect', label: 'Connect' },
];

export function NavLinks() {
  const pathname = usePathname();
  return (
    <nav className="flex items-center gap-2 text-[15px]">
      {LINKS.map((l) => (
        <Link
          key={l.href}
          href={l.href}
          className={cn(
            'rounded-lg px-3 py-1.5 font-medium text-foreground/85 transition-colors hover:text-primary',
            pathname === l.href && 'text-primary',
          )}
        >
          {l.label}
        </Link>
      ))}
    </nav>
  );
}
