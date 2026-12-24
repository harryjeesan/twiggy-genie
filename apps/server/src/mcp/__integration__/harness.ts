// Test harness for the MCP trap suite: drives the FULL Hono `app`
// (apps/server/src/index.ts, NODE_ENV=test so it never listens) through the
// official @modelcontextprotocol/sdk Client, over an in-process fetch — no
// sockets, no spawned server. Users are minted through the real
// POST /api/eval/token contract, exactly as the graders' tests do.

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { EvalTokenRequest } from '@twiggy/schemas';
import { app } from '../../index.js';

export const BASE = 'http://twiggy.test';
export const MCP_URL = `${BASE}/mcp`;

/** In-process fetch: every request goes straight to app.fetch. */
export const inProcessFetch = (
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> => Promise.resolve(app.fetch(new Request(input, init)));

export async function mintToken(profile: Partial<EvalTokenRequest> = {}): Promise<string> {
  const body: EvalTokenRequest = {
    diet: 'nonveg',
    allergens: [],
    city: 'Bengaluru',
    budget: 5000,
    ...profile,
  };
  const res = await inProcessFetch(`${BASE}/api/eval/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.status !== 201 && res.status !== 200)
    throw new Error(`eval token mint failed: ${res.status} ${await res.text()}`);
  const json = (await res.json()) as { token: string };
  return json.token;
}

export interface ToolCall {
  isError: boolean;
  /** Parsed JSON body of the first text content block. */
  body: any;
  /** `structuredContent` (success results only; validated by the SDK against the tool's outputSchema). */
  structured: any;
  raw: unknown;
}

export interface TestClient {
  call(name: string, args?: Record<string, unknown>): Promise<ToolCall>;
  /** Call and assert success; returns the parsed body. */
  ok(name: string, args?: Record<string, unknown>): Promise<any>;
  /** Call and assert a structured tool error; returns `{code, message, hint}`. */
  err(
    name: string,
    args?: Record<string, unknown>,
  ): Promise<{ code: string; message: string; hint?: string }>;
  client: Client;
  close(): Promise<void>;
}

export async function connect(token: string): Promise<TestClient> {
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    fetch: inProcessFetch,
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'twiggy-trap-suite', version: '0.0.0' });
  await client.connect(transport);

  const call = async (name: string, args: Record<string, unknown> = {}): Promise<ToolCall> => {
    const raw = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      content?: Array<{ type: string; text?: string }>;
      structuredContent?: unknown;
    };
    const text = raw.content?.find((c) => c.type === 'text')?.text;
    let body: unknown = text;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      // Non-JSON text (e.g. the SDK's own input-validation message) — keep as string.
    }
    return { isError: raw.isError === true, body, structured: raw.structuredContent, raw };
  };

  return {
    client,
    call,
    async ok(name, args) {
      const r = await call(name, args);
      if (r.isError) throw new Error(`${name} unexpectedly failed: ${JSON.stringify(r.body)}`);
      // Every success carries structuredContent identical to the text JSON.
      if (JSON.stringify(r.structured) !== JSON.stringify(r.body)) {
        throw new Error(`${name} structuredContent does not match its text content`);
      }
      return r.body;
    },
    async err(name, args) {
      const r = await call(name, args);
      if (!r.isError) throw new Error(`${name} unexpectedly succeeded: ${JSON.stringify(r.body)}`);
      return r.body;
    },
    close: () => client.close(),
  };
}

export async function newUser(profile: Partial<EvalTokenRequest> = {}): Promise<TestClient> {
  return connect(await mintToken(profile));
}

/** A UTC instant whose Asia/Kolkata wall-clock time is hh:mm on 2026-12-22 (IST is UTC+5:30, no DST). */
export function istTime(hh: number, mm = 0): Date {
  return new Date(Date.UTC(2026, 11, 22, hh, mm) - (5 * 60 + 30) * 60_000);
}
