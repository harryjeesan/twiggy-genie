import { redirect } from 'next/navigation';
import { GenieApp } from '@/components/genie-app';
import { currentSession } from '@/lib/current-session';

export const dynamic = 'force-dynamic';

export default async function Home() {
  const session = await currentSession();
  // New accounts create their profile before chatting.
  if (session?.kind === 'account' && !session.profile.city.trim()) {
    redirect('/profile?welcome=1');
  }
  return <GenieApp guest={session?.kind !== 'account'} />;
}
