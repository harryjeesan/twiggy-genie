import Link from 'next/link';
import { UserRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { NavLinks } from '@/components/layout/nav-links';
import { currentSession } from '@/lib/current-session';

/** Floats over the background photos: no bar, just the logo, links and account actions. */
export async function SiteHeader() {
  const session = await currentSession();
  const isAccount = session?.kind === 'account';
  return (
    <header className="bg-gradient-to-b from-black/50 to-transparent">
      <div className="flex flex-wrap items-center gap-x-8 gap-y-2 px-4 py-3 sm:px-7 sm:py-4">
        <Link href="/" className="text-xl font-bold tracking-tight sm:text-2xl">
          Twiggy <span className="text-primary">Genie</span>
        </Link>
        <NavLinks />
        <div className="ml-auto flex min-w-0 items-center gap-3 text-sm">
          {isAccount ? (
            <form action="/api/auth/logout" method="post">
              <Button type="submit" variant="ghost">
                Log out
              </Button>
            </form>
          ) : (
            <>
              <Link
                href="/login"
                className="px-2 py-2 font-medium text-foreground hover:text-primary"
              >
                Log in
              </Link>
              <Link
                href="/signup"
                className="rounded-xl bg-primary px-5 py-2.5 font-medium text-primary-foreground shadow-lg shadow-primary/25 transition-opacity hover:opacity-90"
              >
                Sign up
              </Link>
            </>
          )}
          <Link
            href="/profile"
            aria-label={isAccount ? `Your profile (${session.email})` : 'Your profile'}
            title={isAccount ? session.email : 'Your profile'}
            className="grid size-11 shrink-0 place-items-center rounded-full border-2 border-primary/70 bg-black/30 backdrop-blur transition-colors hover:border-primary hover:bg-primary/15"
          >
            <UserRound className="size-5" />
          </Link>
        </div>
      </div>
    </header>
  );
}
