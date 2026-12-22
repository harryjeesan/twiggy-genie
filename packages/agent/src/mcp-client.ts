/**
 * Thin wrapper around the AI SDK's MCP client (`@ai-sdk/mcp`). This is the
 * ONLY place that knows whether it's talking to the local mock server or a
 * real `/mcp` deployment -- everything else in the agent just sees a
 * `GenieTools` object.
 *
 * Swapping mock -> real: set `TWIGGY_MCP_URL` + `TWIGGY_MCP_TOKEN`, or just
 * `TWIGGY_API_URL` to mint a dev token (see `config.ts`). Tool shapes are
 * `@twiggy/schemas`, shared with the real server.
 */
import { createMCPClient, type MCPClient } from '@ai-sdk/mcp';
import type { ToolSet } from 'ai';
import { resolveMcpTarget, resolveRealMcpConnection } from './config';
import type { UserProfile } from './types';
import { withConfirmationGate, type ConfirmationGateState } from './policy/confirmation-gate';

export interface GenieMcpSession {
  client: MCPClient;
  /**
   * AI-SDK tool set, ready to pass to `streamText({ tools })`. Normalized
   * (see `normalizeMcpTools`): `execute` returns parsed data and throws
   * `McpToolError` on tool errors, never the raw MCP envelope.
   */
  tools: ToolSet;
  /** Low-level direct call, used by the deterministic stub model and by tests. */
  callTool: (name: string, args?: Record<string, unknown>) => Promise<CallToolJson>;
  close: () => Promise<void>;
}

export interface CallToolJson {
  isError: boolean;
  data: Record<string, unknown>;
}

/**
 * Unwraps an MCP `CallToolResult` envelope (`{content, structuredContent,
 * isError}`) into `{isError, data}`: `structuredContent` when present, else
 * the first text block parsed as JSON (the real server's error results only
 * carry `{code, message, hint}` as JSON text). A value that is not an MCP
 * envelope at all is passed through as already-parsed data.
 */
export function parseCallToolResult(result: unknown): CallToolJson {
  if (result == null || typeof result !== 'object') {
    return { isError: false, data: result == null ? {} : { value: result } };
  }
  const r = result as {
    isError?: unknown;
    structuredContent?: Record<string, unknown>;
    content?: unknown;
  };
  const isEnvelope = Array.isArray(r.content) || r.structuredContent != null;
  if (!isEnvelope) return { isError: false, data: result as Record<string, unknown> };
  const isError = r.isError === true;
  if (r.structuredContent && typeof r.structuredContent === 'object') {
    return { isError, data: r.structuredContent };
  }
  const text = ((r.content as unknown[]) ?? []).find(
    (c): c is { type: 'text'; text: string } => (c as { type?: string }).type === 'text',
  )?.text;
  try {
    const parsed: unknown = text ? JSON.parse(text) : {};
    return {
      isError,
      data:
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : { value: parsed },
    };
  } catch {
    return { isError, data: isError ? { code: 'TOOL_ERROR', message: text ?? '' } : { raw: text } };
  }
}

/**
 * Thrown by a normalized tool's `execute` when the MCP server answered with
 * `isError: true`. Throwing (rather than returning) is what makes the AI SDK
 * emit a `tool-error` part, so `llm-turn-model.ts` can report `isError: true`
 * with the structured `{code, message, hint}` in `data`. The message is that
 * same JSON, which is exactly what the model reads back as the tool's output.
 */
export class McpToolError extends Error {
  readonly code: string;
  constructor(
    readonly toolName: string,
    readonly data: Record<string, unknown>,
  ) {
    super(JSON.stringify(data));
    this.name = 'McpToolError';
    this.code = typeof data.code === 'string' ? data.code : 'TOOL_ERROR';
  }

  /** The AI SDK stringifies tool errors for the model; keep that pure JSON. */
  override toString(): string {
    return this.message;
  }
}

const NORMALIZED = Symbol.for('twiggy.agent.normalizedTool');

type ExecutableTool = ToolSet[string] & {
  execute?: (input: unknown, options: unknown) => unknown;
  [NORMALIZED]?: true;
};

/**
 * Makes `@ai-sdk/mcp` tools LLM-ready: each `execute` returns the parsed
 * data (the same shape the stub path gets from `callTool`) instead of the raw
 * `CallToolResult` envelope, and throws `McpToolError` on `isError`. Also
 * drops the MCP-specific `toModelOutput`, so the model reads plain JSON.
 * Idempotent.
 */
export function normalizeMcpTools(tools: ToolSet): ToolSet {
  const out: ToolSet = {};
  for (const [name, t] of Object.entries(tools) as Array<[string, ExecutableTool]>) {
    if (t[NORMALIZED] || typeof t.execute !== 'function') {
      out[name] = t;
      continue;
    }
    const original = t.execute.bind(t);
    out[name] = {
      ...t,
      toModelOutput: undefined,
      [NORMALIZED]: true,
      execute: async (input: unknown, options: unknown) => {
        const parsed = parseCallToolResult(await original(input, options));
        if (parsed.isError) throw new McpToolError(name, parsed.data);
        return parsed.data;
      },
    } as unknown as ToolSet[string];
  }
  return out;
}

export async function connectToMcpServer(opts: {
  url: string;
  bearerToken: string;
}): Promise<GenieMcpSession> {
  const client = await createMCPClient({
    transport: {
      type: 'http',
      url: opts.url,
      headers: { Authorization: `Bearer ${opts.bearerToken}` },
    },
    clientName: 'twiggy-genie',
  });

  const callTool = async (name: string, args?: Record<string, unknown>): Promise<CallToolJson> => {
    const result = await client.callTool({ name, arguments: args });
    return parseCallToolResult(result);
  };

  const rawTools = await client.tools();

  return {
    client,
    tools: normalizeMcpTools(rawTools as unknown as ToolSet),
    callTool,
    close: () => client.close(),
  };
}

export interface ProfileMcpConnection {
  session: GenieMcpSession;
  /** Twiggy server base URL (for REST side channels like recent orders), when real. */
  apiUrl?: string;
  bearerToken: string;
  isMock: boolean;
}

/**
 * One-call connect for apps and scripts: uses the real server when env
 * configures one (see `config.ts`), otherwise starts the in-process mock
 * fixture server and mints a mock token for `profile`.
 */
export async function connectForProfile(profile: UserProfile): Promise<ProfileMcpConnection> {
  const real = await resolveRealMcpConnection(profile);
  if (real) {
    const session = await connectToMcpServer({ url: real.url, bearerToken: real.token });
    return { session, apiUrl: real.apiUrl, bearerToken: real.token, isMock: false };
  }
  const { startMockMcpServer, mintMockToken } = await import('./mock-mcp/server');
  const mock = await startMockMcpServer();
  const { token } = mintMockToken({ ...profile });
  const session = await connectToMcpServer({ url: mock.mcpUrl, bearerToken: token });
  return { session, bearerToken: token, isMock: true };
}

/** Connect using env-resolved target (`resolveMcpTarget`) plus an explicit bearer token. */
export async function connectWithEnv(bearerToken: string): Promise<GenieMcpSession> {
  const { url } = resolveMcpTarget();
  return connectToMcpServer({ url, bearerToken });
}

/**
 * Wraps a raw `GenieMcpSession`'s tools so `place_order` can only ever run
 * through the code-level confirmation gate (see `policy/confirmation-gate.ts`).
 * This is the agent-side enforcement the brief calls for -- real guardrails
 * still live server-side; this is defense in depth plus a hard guarantee
 * that no model, including a jailbroken one, can call this package's
 * `place_order` tool without the gate passing first.
 */
export function withGatedTools(
  session: GenieMcpSession,
  gateState: ConfirmationGateState,
): GenieMcpSession {
  return {
    ...session,
    tools: withConfirmationGate(session.tools, gateState, session.callTool),
  };
}
