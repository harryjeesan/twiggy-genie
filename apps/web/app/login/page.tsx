import type { Metadata } from 'next';
import { AuthForm } from '@/components/auth/auth-form';

export const metadata: Metadata = {
  title: 'Log in',
  description: 'Log in to Twiggy Genie to see your saved profile and orders.',
  alternates: { canonical: '/login' },
};

export default function Page() {
  return <AuthForm mode="login" />;
}
