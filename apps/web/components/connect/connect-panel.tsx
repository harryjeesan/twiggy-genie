'use client';

import { useCallback, useEffect, useState } from 'react';
import { Bot, Check, Copy, KeyRound, Monitor, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { FormAlert } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';

const PLACEHOLDER = '<YOUR_TWIGGY_TOKEN>';

function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } catch {
          // Clipboard blocked (e.g. insecure context): the text is selectable anyway.
        }
      }}
    >
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      {copied ? 'Copied' : label}
    </Button>
  );
}

function Snippet({ title, hint, code }: { title: string; hint: React.ReactNode; code: string }) {
  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-2">
        <div className="flex flex-col gap-1">
          <CardTitle>{title}</CardTitle>
          <p className="text-xs text-muted-foreground">{hint}</p>
        </div>
        <CopyButton text={code} />
      </CardHeader>
      <CardContent>
        <pre className="overflow-x-auto rounded-[var(--radius)] border border-border bg-muted p-3 text-xs">
          <code>{code}</code>
        </pre>
      </CardContent>
    </Card>
  );
}

interface TokenSummary {
  id: string;
  label: 'login' | 'assistant' | null;
  created_at: string;
  current: boolean;
}

const LABELS: Record<string, { name: string; icon: typeof Bot }> = {
  assistant: { name: 'AI assistant token', icon: Bot },
  login: { name: 'Browser login', icon: Monitor },
};

/**
 * Everything that can act as you: assistant tokens made here and browser logins. Revoking one
 * cuts it off at once. The token this browser uses can't be revoked here; Log out ends it.
 */
function YourTokens({ reloadKey }: { reloadKey: number }) {
  const [tokens, setTokens] = useState<TokenSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/tokens');
      const body = (await res.json().catch(() => ({}))) as {
        tokens?: TokenSummary[];
        error?: string;
      };
      if (!res.ok || !body.tokens) {
        setError(body.error ?? 'Could not load your tokens.');
        return;
      }
      setError(null);
      setTokens(body.tokens);
    } catch {
      setError('Could not reach the server. Check your connection and try again.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  async function revoke(id: string) {
    setRevoking(id);
    setError(null);
    try {
      const res = await fetch(`/api/tokens/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(body.error ?? 'Could not revoke the token.');
      }
      await load();
    } catch {
      setError('Could not reach the server. Check your connection and try again.');
    } finally {
      setRevoking(null);
      setConfirming(null);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Your tokens</CardTitle>
        <p className="text-xs text-muted-foreground">
          Everything that can order as you. Revoke a token you no longer use, or one you think
          someone else has: it stops working at once. Revoking a browser login logs that browser
          out.
        </p>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <FormAlert>{error}</FormAlert>
        {tokens === null && !error && <p className="text-xs text-muted-foreground">Loading…</p>}
        {tokens?.length === 0 && <p className="text-xs text-muted-foreground">No tokens.</p>}
        <ul className="flex flex-col divide-y divide-border">
          {tokens?.map((t) => {
            const kind = (t.label && LABELS[t.label]) || { name: 'Older token', icon: KeyRound };
            const Icon = kind.icon;
            return (
              <li key={t.id} className="flex flex-wrap items-center gap-3 py-2.5 text-sm">
                <Icon className="size-4 shrink-0 text-primary" aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 font-medium">
                    {kind.name}
                    {t.current && <Badge>This browser</Badge>}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    Created{' '}
                    {new Date(t.created_at).toLocaleString('en-IN', {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    })}
                  </div>
                </div>
                {t.current ? (
                  <span className="text-xs text-muted-foreground">Use Log out to end it</span>
                ) : confirming === t.id ? (
                  <div className="flex items-center gap-1">
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={revoking === t.id}
                      onClick={() => void revoke(t.id)}
                    >
                      {revoking === t.id ? 'Revoking…' : 'Yes, revoke'}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>
                      Keep
                    </Button>
                  </div>
                ) : (
                  <Button size="sm" variant="secondary" onClick={() => setConfirming(t.id)}>
                    Revoke
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

export function ConnectPanel({ mcpUrl }: { mcpUrl: string }) {
  const [reloadKey, setReloadKey] = useState(0);
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function mint() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/tokens', { method: 'POST' });
      const body = (await res.json().catch(() => ({}))) as { token?: string; error?: string };
      if (!res.ok || !body.token) {
        setError(body.error ?? 'Could not create a token. Please try again.');
        return;
      }
      setToken(body.token);
      setReloadKey((k) => k + 1);
    } catch {
      setError('Could not reach the server. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  const t = token ?? PLACEHOLDER;
  const desktop = JSON.stringify(
    {
      mcpServers: {
        twiggy: {
          command: 'npx',
          args: ['-y', 'mcp-remote', mcpUrl, '--header', 'Authorization:${TWIGGY_AUTH}'],
          env: { TWIGGY_AUTH: `Bearer ${t}` },
        },
      },
    },
    null,
    2,
  );
  const claudeCode = `claude mcp add --transport http twiggy ${mcpUrl} --header "Authorization: Bearer ${t}"`;
  const inspector = `npx @modelcontextprotocol/inspector

# In the Inspector UI:
#   Transport type:  Streamable HTTP
#   URL:             ${mcpUrl}
#   Authentication:  header "Authorization", value "Bearer ${t}"
# then Connect -> Tools -> List Tools`;

  return (
    <div className="flex flex-col gap-4">
      <Card className="border-primary/40">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <KeyRound className="size-4 text-primary" /> Your MCP token
          </CardTitle>
          <p className="text-xs text-muted-foreground">
            A personal token lets your own AI assistant order on Twiggy as you, with your profile
            and every safety check (allergens, diet, budget, confirmation before ordering).
          </p>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <FormAlert>{error}</FormAlert>
          {token ? (
            <>
              <div className="flex items-start gap-2 rounded-[var(--radius)] bg-warning/10 px-3 py-2 text-xs text-warning">
                <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
                <span>
                  Copy this token now. It is shown only once and can&apos;t be retrieved later.
                  Store it somewhere safe, like a password manager: anyone with it can order food on
                  your account.
                </span>
              </div>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 break-all rounded-[var(--radius)] border border-border bg-muted px-3 py-2 text-xs">
                  {token}
                </code>
                <CopyButton text={token} label="Copy token" />
              </div>
              <p className="text-xs text-muted-foreground">
                The snippets below already include it. Leaving this page hides it.
              </p>
            </>
          ) : (
            <div>
              <Button onClick={mint} disabled={busy}>
                {busy ? 'Creating…' : 'Create a new MCP token'}
              </Button>
            </div>
          )}
          <div className="text-xs text-muted-foreground">
            Server URL: <code className="text-foreground">{mcpUrl}</code>
          </div>
        </CardContent>
      </Card>
      <YourTokens reloadKey={reloadKey} />

      <Snippet
        title="Claude Desktop"
        hint={
          <>
            Add to <code>claude_desktop_config.json</code> (Settings → Developer → Edit Config),
            then restart Claude Desktop. Uses the <code>mcp-remote</code> bridge; needs Node.js.
          </>
        }
        code={desktop}
      />
      <Snippet title="Claude Code" hint="Run in your terminal." code={claudeCode} />
      <Snippet title="MCP Inspector" hint="For testing the tools by hand." code={inspector} />
    </div>
  );
}
