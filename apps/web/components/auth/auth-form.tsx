'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { FieldError, FormAlert, Input, Label } from '@/components/ui/input';

type Mode = 'login' | 'signup';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validate(mode: Mode, email: string, password: string, confirm: string) {
  const errors: { email?: string; password?: string; confirm?: string } = {};
  if (!email.trim()) errors.email = 'Enter your email address.';
  else if (!EMAIL_RE.test(email.trim())) errors.email = 'Enter a valid email address.';
  if (!password) errors.password = 'Enter your password.';
  else if (mode === 'signup' && password.length < 8)
    errors.password = 'Password must be at least 8 characters.';
  if (mode === 'signup' && password && confirm !== password)
    errors.confirm = 'Passwords do not match.';
  return errors;
}

export function AuthForm({ mode, notice }: { mode: Mode; notice?: string }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const errors = touched ? validate(mode, email, password, confirm) : {};
  const isSignup = mode === 'signup';

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    setError(null);
    if (Object.keys(validate(mode, email, password, confirm)).length > 0) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/auth/${mode}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const body = (await res.json().catch(() => ({}))) as { next?: string; error?: string };
      if (!res.ok) {
        setError(body.error ?? 'Something went wrong. Please try again.');
        return;
      }
      // Full navigation so the header picks up the new session.
      window.location.assign(body.next ?? '/');
    } catch {
      setError('Could not reach the server. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex w-full max-w-sm flex-col gap-4 p-4 pt-12">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            {isSignup ? 'Create your Twiggy account' : 'Log in to Twiggy'}
          </CardTitle>
          <p className="text-xs text-muted-foreground">
            {isSignup
              ? 'Save your diet, allergens and budget so Genie (and any AI assistant you connect) orders safely for you.'
              : 'Welcome back. Genie will use your saved profile.'}
          </p>
        </CardHeader>
        <CardContent>
          <form className="flex flex-col gap-3" onSubmit={onSubmit} noValidate>
            {notice && !error && <FormAlert variant="success">{notice}</FormAlert>}
            <FormAlert>{error}</FormAlert>
            <div className="flex flex-col gap-1">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                aria-invalid={Boolean(errors.email)}
                aria-describedby="email-error"
                disabled={busy}
              />
              <FieldError id="email-error">{errors.email}</FieldError>
            </div>
            <div className="flex flex-col gap-1">
              <div className="flex items-baseline justify-between">
                <Label htmlFor="password">Password</Label>
                {!isSignup && (
                  <Link href="/forgot-password" className="text-xs text-primary hover:underline">
                    Forgot password?
                  </Link>
                )}
              </div>
              <Input
                id="password"
                type="password"
                autoComplete={isSignup ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                aria-invalid={Boolean(errors.password)}
                aria-describedby="password-error"
                disabled={busy}
              />
              <FieldError id="password-error">{errors.password}</FieldError>
              {isSignup && !errors.password && (
                <p className="text-xs text-muted-foreground">At least 8 characters.</p>
              )}
            </div>
            {isSignup && (
              <div className="flex flex-col gap-1">
                <Label htmlFor="confirm">Confirm password</Label>
                <Input
                  id="confirm"
                  type="password"
                  autoComplete="new-password"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  aria-invalid={Boolean(errors.confirm)}
                  aria-describedby="confirm-error"
                  disabled={busy}
                />
                <FieldError id="confirm-error">{errors.confirm}</FieldError>
              </div>
            )}
            <Button type="submit" disabled={busy}>
              {busy ? 'Please wait…' : isSignup ? 'Sign up' : 'Log in'}
            </Button>
          </form>
        </CardContent>
      </Card>
      <p className="text-center text-xs text-muted-foreground">
        {isSignup ? (
          <>
            Already have an account?{' '}
            <Link href="/login" className="text-primary hover:underline">
              Log in
            </Link>
          </>
        ) : (
          <>
            New here?{' '}
            <Link href="/signup" className="text-primary hover:underline">
              Create an account
            </Link>
          </>
        )}
        {' · '}
        <Link href="/" className="hover:underline">
          Continue as guest
        </Link>
      </p>
    </main>
  );
}
