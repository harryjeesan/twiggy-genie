import type { Metadata } from 'next';
import { AuthForm } from '@/components/auth/auth-form';

export const metadata: Metadata = { title: 'Log in · Twiggy Genie' };

export default function Page() {
  return <AuthForm mode="login" />;
}
