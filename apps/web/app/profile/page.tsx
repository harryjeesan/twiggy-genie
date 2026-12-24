import type { Metadata } from 'next';
import Link from 'next/link';
import { ALLERGEN_VALUES, CITY_AREAS, DIET_VALUES, KNOWN_CITIES } from '@twiggy/schemas';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { FormAlert } from '@/components/ui/input';
import { ProfileForm } from '@/components/profile/profile-form';
import { currentAccountToken, currentSession } from '@/lib/current-session';
import { DEFAULT_DEMO_PROFILE } from '@/lib/genie-session';
import { formatRupees } from '@/lib/utils';
import { callTwiggyApi, type ApiProfile } from '@/lib/twiggy-api';

export const metadata: Metadata = {
  title: 'Profile',
  // Personal page: never in search results.
  robots: { index: false, follow: false },
};
export const dynamic = 'force-dynamic';

export default async function ProfilePage({
  searchParams,
}: {
  searchParams: Promise<{ welcome?: string }>;
}) {
  const { welcome } = await searchParams;
  const session = await currentSession();
  const token = await currentAccountToken();

  if (session?.kind !== 'account' || !token) {
    const p = session?.profile ?? DEFAULT_DEMO_PROFILE;
    return (
      <main className="mx-auto flex w-full max-w-xl flex-col gap-4 p-4 pt-8">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">You&apos;re a Guest</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 text-sm">
            <p className="text-muted-foreground">
              Guests chat with a demo profile: {p.diet}, allergens{' '}
              {p.allergens.length ? p.allergens.join(', ') : 'none'}, {p.city}
              {p.budget ? `, ${formatRupees(p.budget)}` : ''}.
            </p>
            <p>
              <Link href="/signup" className="font-medium text-primary hover:underline">
                Sign up to save your profile and orders
              </Link>{' '}
              or{' '}
              <Link href="/login" className="text-primary hover:underline">
                log in
              </Link>
              .
            </p>
          </CardContent>
        </Card>
      </main>
    );
  }

  const res = await callTwiggyApi<ApiProfile>('/me/profile', { token });
  const isWelcome = welcome === '1' || !res.data?.city;

  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-4 p-4 pt-8">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            {isWelcome
              ? 'Create your food profile'
              : res.ok && res.data?.display_name
                ? `${res.data.display_name}'s food profile`
                : 'Your food profile'}
          </CardTitle>
          <p className="text-xs text-muted-foreground">
            {isWelcome
              ? 'Tell Genie what you eat before your first order. You can change it any time.'
              : `Signed in as ${session.email ?? 'you'}. Genie and every assistant you connect use this profile.`}
          </p>
        </CardHeader>
        <CardContent>
          {res.ok && res.data ? (
            <ProfileForm
              initial={{
                displayName: res.data.display_name ?? '',
                diet: res.data.diet,
                allergens: res.data.allergens,
                city: res.data.city,
                address: res.data.address ?? '',
                lat: res.data.lat ?? null,
                lng: res.data.lng ?? null,
                // A missing budget reads back as a very large "no limit" value; start new profiles at ₹500.
                budget: isWelcome ? null : (res.data.budget ?? null),
              }}
              diets={DIET_VALUES}
              allergens={ALLERGEN_VALUES}
              cities={KNOWN_CITIES}
              areas={CITY_AREAS}
              welcome={isWelcome}
            />
          ) : (
            <FormAlert>
              {res.status === 401
                ? 'Your session has expired. Please log in again.'
                : (res.error ?? 'Could not load your profile.')}
            </FormAlert>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
