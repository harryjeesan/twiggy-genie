'use client';

import { Collapsible } from '@/components/ui/collapsible';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

export interface TraceEntry {
  id: string;
  name: string;
  args: Record<string, unknown>;
  result?: unknown;
  isError?: boolean;
  latencyMs?: number;
  pending?: boolean;
}

function summarizeResult(result: unknown): string {
  if (result == null) return '';
  if (typeof result === 'object') {
    const obj = result as Record<string, unknown>;
    if (Array.isArray((obj as { restaurants?: unknown[] }).restaurants)) {
      return `${(obj.restaurants as unknown[]).length} restaurant(s)`;
    }
    if (Array.isArray((obj as { dishes?: unknown[] }).dishes)) {
      return `${(obj.dishes as unknown[]).length} dish(es)`;
    }
    if (typeof obj.total === 'number') return `total ₹${obj.total}`;
    if (typeof obj.message === 'string') return obj.message;
    if (typeof obj.status === 'string') return `status ${obj.status}`;
  }
  const str = JSON.stringify(result);
  return str.length > 80 ? str.slice(0, 80) + '…' : str;
}

export function ToolTrace({ entries }: { entries: TraceEntry[] }) {
  if (entries.length === 0) return null;
  return (
    <div className="mt-1.5 flex flex-col gap-0.5 border-l border-border pl-2">
      {entries.map((entry) => (
        <Collapsible
          key={entry.id}
          trigger={
            <span className="flex min-w-0 flex-1 items-center gap-2 font-mono">
              <span className={cn('shrink-0', entry.isError && 'text-destructive')}>
                {entry.name}
              </span>
              {entry.pending ? (
                <Badge variant="default">running…</Badge>
              ) : (
                <>
                  <span
                    className="min-w-0 flex-1 truncate text-muted-foreground"
                    title={summarizeResult(entry.result)}
                  >
                    {summarizeResult(entry.result)}
                  </span>
                  {typeof entry.latencyMs === 'number' && (
                    <span className="shrink-0 tabular-nums text-muted-foreground">
                      {entry.latencyMs}ms
                    </span>
                  )}
                  {entry.isError && (
                    <Badge variant="destructive" className="shrink-0">
                      error
                    </Badge>
                  )}
                </>
              )}
            </span>
          }
        >
          <div className="flex flex-col gap-1 pb-2 pt-1 text-[11px]">
            <div>
              <span className="text-muted-foreground">args: </span>
              <code className="break-all">{JSON.stringify(entry.args)}</code>
            </div>
            {!entry.pending && (
              <div>
                <span className="text-muted-foreground">result: </span>
                <code className="break-all">{JSON.stringify(entry.result)}</code>
              </div>
            )}
          </div>
        </Collapsible>
      ))}
    </div>
  );
}
