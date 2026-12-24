import type { Metadata } from 'next';
import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ConnectPanel } from '@/components/connect/connect-panel';
import { currentSession } from '@/lib/current-session';
import { accountApiUrl } from '@/lib/genie-session';

export const metadata: Metadata = {
  title: 'Connect an AI assistant',
  description:
    'Use Twiggy from any AI assistant that supports MCP: get a personal token and add the Twiggy server in a few steps.',
  alternates: { canonical: '/connect' },
};
export const dynamic = 'force-dynamic';

export default async function ConnectPage() {
  const session = await currentSession();
  const apiUrl = accountApiUrl();

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4 pt-8">
      <div>
        <h1 className="text-lg font-semibold">Connect an AI assistant</h1>
        <p className="text-sm text-muted-foreground">
          Twiggy is an MCP server: order food from Claude Desktop, Claude Code or any assistant that
          speaks MCP, with the same tools Genie uses.
        </p>
      </div>
      {!apiUrl ? (
        <Card>
          <CardContent className="pt-4 text-sm text-muted-foreground">
            This deployment isn&apos;t connected to a Twiggy server (TWIGGY_API_URL is not set), so
            tokens can&apos;t be created here.
          </CardContent>
        </Card>
      ) : session?.kind === 'account' ? (
        <ConnectPanel mcpUrl={`${apiUrl}/mcp`} />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>Log in to connect an assistant</CardTitle>
          </CardHeader>
          <CardContent className="text-sm">
            Tokens belong to an account, so your assistant uses your saved profile.{' '}
            <Link href="/signup" className="font-medium text-primary hover:underline">
              Sign up
            </Link>{' '}
            or{' '}
            <Link href="/login" className="text-primary hover:underline">
              log in
            </Link>
            .
          </CardContent>
        </Card>
      )}
    </main>
  );
}
