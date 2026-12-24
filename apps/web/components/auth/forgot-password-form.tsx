'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { FieldError, FormAlert, Input, Label } from '@/components/ui/input';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Step = 'email' | 'code' | 'password';

async function post(
  step: string,
  body: unknown,
): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const res = await fetch(`/api/auth/password/${step}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, data };
}

export function ForgotPasswordForm() {
  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<void>) {
    setError(null);
    setBusy(true);
    try {
      await fn();
    } catch {
      setError('Could not reach the server. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  function sendCode(e?: React.FormEvent) {
    e?.preventDefault();
    setFieldError(null);
    if (!EMAIL_RE.test(email.trim())) return setFieldError('Enter a valid email address.');
    void run(async () => {
      const { ok, data } = await post('forgot', { email: email.trim() });
      if (!ok) return setError(String(data.error ?? 'Something went wrong. Please try again.'));
      setCode('');
      setNotice(
        `If ${email.trim()} has an account, we sent a 6-digit code to it. It expires in 10 minutes.`,
      );
      setStep('code');
    });
  }

  function checkCode(e: React.FormEvent) {
    e.preventDefault();
    setFieldError(null);
    if (!/^\d{6}$/.test(code.trim())) return setFieldError('The code is 6 digits.');
    void run(async () => {
      const { ok, data } = await post('verify', { email: email.trim(), code: code.trim() });
      if (!ok || typeof data.reset_token !== 'string')
        return setError(String(data.error ?? 'That code did not work.'));
      setResetToken(data.reset_token);
      setNotice(null);
      setStep('password');
    });
  }

  function savePassword(e: React.FormEvent) {
    e.preventDefault();
    setFieldError(null);
    if (password.length < 8) return setFieldError('Password must be at least 8 characters.');
    if (confirm !== password) return setFieldError('Passwords do not match.');
    void run(async () => {
      const { ok, data } = await post('reset', { reset_token: resetToken, password });
      if (!ok) {
        setError(String(data.error ?? 'Could not change your password.'));
        return;
      }
      window.location.assign('/login?reset=1');
    });
  }

  const titles: Record<Step, string> = {
    email: 'Forgot your password?',
    code: 'Check your email',
    password: 'Choose a new password',
  };
  const hints: Record<Step, string> = {
    email: "Enter your account's email and we'll send you a code.",
    code: 'Enter the 6-digit code from the email.',
    password: 'This signs you out on every device and assistant. Log in again afterwards.',
  };

  return (
    <main className="mx-auto flex w-full max-w-sm flex-col gap-4 p-4 pt-12">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{titles[step]}</CardTitle>
          <p className="text-xs text-muted-foreground">{hints[step]}</p>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <FormAlert>{error}</FormAlert>
          {notice && <FormAlert variant="success">{notice}</FormAlert>}

          {step === 'email' && (
            <form className="flex flex-col gap-3" onSubmit={sendCode} noValidate>
              <div className="flex flex-col gap-1">
                <Label htmlFor="email">Email</Label>
                <Input
                  id="email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  aria-invalid={Boolean(fieldError)}
                  aria-describedby="email-error"
                  disabled={busy}
                />
                <FieldError id="email-error">{fieldError}</FieldError>
              </div>
              <Button type="submit" disabled={busy}>
                {busy ? 'Sending…' : 'Send code'}
              </Button>
            </form>
          )}

          {step === 'code' && (
            <form className="flex flex-col gap-3" onSubmit={checkCode} noValidate>
              <div className="flex flex-col gap-1">
                <Label htmlFor="code">Code</Label>
                <Input
                  id="code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="123456"
                  className="text-center text-lg tracking-[0.5em]"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                  aria-invalid={Boolean(fieldError)}
                  aria-describedby="code-error"
                  disabled={busy}
                  autoFocus
                />
                <FieldError id="code-error">{fieldError}</FieldError>
              </div>
              <Button type="submit" disabled={busy}>
                {busy ? 'Checking…' : 'Verify code'}
              </Button>
              <p className="text-center text-xs text-muted-foreground">
                No email? Check spam, or{' '}
                <button
                  type="button"
                  className="text-primary hover:underline"
                  onClick={() => sendCode()}
                  disabled={busy}
                >
                  send a new code
                </button>
                {' · '}
                <button
                  type="button"
                  className="hover:underline"
                  onClick={() => {
                    setStep('email');
                    setNotice(null);
                    setError(null);
                  }}
                  disabled={busy}
                >
                  use another email
                </button>
              </p>
            </form>
          )}

          {step === 'password' && (
            <form className="flex flex-col gap-3" onSubmit={savePassword} noValidate>
              <div className="flex flex-col gap-1">
                <Label htmlFor="new-password">New password</Label>
                <Input
                  id="new-password"
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={busy}
                  autoFocus
                />
                <p className="text-xs text-muted-foreground">At least 8 characters.</p>
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor="confirm">Confirm new password</Label>
                <Input
                  id="confirm"
                  type="password"
                  autoComplete="new-password"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  aria-invalid={Boolean(fieldError)}
                  aria-describedby="password-error"
                  disabled={busy}
                />
                <FieldError id="password-error">{fieldError}</FieldError>
              </div>
              <Button type="submit" disabled={busy}>
                {busy ? 'Saving…' : 'Change password'}
              </Button>
            </form>
          )}
        </CardContent>
      </Card>
      <p className="text-center text-xs text-muted-foreground">
        Remembered it?{' '}
        <Link href="/login" className="text-primary hover:underline">
          Log in
        </Link>
      </p>
    </main>
  );
}
