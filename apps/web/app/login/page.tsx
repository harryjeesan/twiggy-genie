import type { Metadata } from 'next';
import { AuthForm } from '@/components/auth/auth-form';

export const metadata: Metadata = {
  title: 'Log in',
  description: 'Log in to Twiggy Genie to see your saved profile and orders.',
  alternates: { canonical: '/login' },
};

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { reset } = await searchParams;
  return (
    <AuthForm
      mode="login"
      notice={reset === '1' ? 'Password changed. Log in with your new password.' : undefined}
    />
  );
}
