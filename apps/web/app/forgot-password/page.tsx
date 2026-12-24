import type { Metadata } from 'next';
import { ForgotPasswordForm } from '@/components/auth/forgot-password-form';

export const metadata: Metadata = {
  title: 'Forgot password',
  description: 'Get a code by email and choose a new Twiggy Genie password.',
  alternates: { canonical: '/forgot-password' },
};

export default function Page() {
  return <ForgotPasswordForm />;
}
