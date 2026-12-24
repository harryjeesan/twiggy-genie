import type { Metadata } from 'next';
import { AuthForm } from '@/components/auth/auth-form';

export const metadata: Metadata = {
  title: 'Sign up',
  description:
    'Create a Twiggy Genie account to save your diet, allergens, city and budget, and keep your orders.',
  alternates: { canonical: '/signup' },
};

export default function Page() {
  return <AuthForm mode="signup" />;
}
