import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { NavLinks } from '@/components/layout/nav-links';
import { currentSession } from '@/lib/current-session';

export async function SiteHeader() {
  const session = await currentSession();
  const isAccount = session?.kind === 'account';
  return (
    <header className="glass rounded-none border-x-0 border-t-0">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 px-4 py-2">
        <Link href="/" className="text-sm font-semibold">
          Twiggy <span className="text-primary">Genie</span>
        </Link>
        <NavLinks />
        <div className="ml-auto flex min-w-0 items-center gap-2 text-xs">
          {isAccount ? (
            <>
              <span className="truncate text-muted-foreground" title={session.email}>
                {session.email}
              </span>
              <form action="/api/auth/logout" method="post">
                <Button type="submit" size="sm" variant="ghost">
                  Log out
                </Button>
              </form>
            </>
          ) : (
            <>
              <Badge>Guest</Badge>
              <Link
                href="/login"
                className="rounded-[var(--radius)] px-3 py-1.5 text-foreground hover:bg-accent"
              >
                Log in
              </Link>
              <Link
                href="/signup"
                className="rounded-[var(--radius)] bg-primary px-3 py-1.5 font-medium text-primary-foreground hover:opacity-90"
              >
                Sign up
              </Link>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
