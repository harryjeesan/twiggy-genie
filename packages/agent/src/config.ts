/**
 * Environment-driven config for the agent. Swapping the mock MCP server for
 * the real one, or swapping the LLM provider, only ever requires changing
 * env vars -- never the agent code.
 *
 * MCP target resolution (first match wins):
 *   1. `TWIGGY_MCP_URL` (or legacy `MCP_SERVER_URL`): explicit /mcp endpoint.
 *   2. `TWIGGY_API_URL`: the Twiggy server's base URL; /mcp is appended.
 *   3. Otherwise: the local mock fixture server (`mock-mcp/`).
 *
 * Bearer token resolution for a real target:
 *   1. `TWIGGY_MCP_TOKEN` (or legacy `MCP_BEARER_TOKEN`).
 *   2. Dev convenience: mint a fresh user via `POST {api}/api/eval/token`
 *      with the session's profile. Never hardcode tokens.
 */
import { EvalTokenResponseSchema } from '@twiggy/schemas';
import type { UserProfile } from './types';

export interface AgentConfig {
  /** Multiplier the order simulator uses; passed through to the mock server too. */
  simSpeed: number;
  /** Max tool-calling steps per agent turn, safety valve against loops. */
  maxToolSteps: number;
  /** User messages allowed per chat session (caps LLM spend per conversation). */
  maxUserMessages: number;
}

type Env = Record<string, string | undefined>;

function read(env: Env, ...names: string[]): string | undefined {
  for (const n of names) {
    const v = env[n]?.trim();
    if (v) return v;
  }
  return undefined;
}

/** Drops trailing slashes. A loop, not `/\/+$/`, which is quadratic on long runs of '/'. */
export function stripTrailingSlash(url: string): string {
  let end = url.length;
  while (end > 0 && url.charCodeAt(end - 1) === 47 /* '/' */) end--;
  return url.slice(0, end);
}

export interface McpTarget {
  /** Streamable HTTP endpoint, e.g. "http://localhost:8787/mcp". */
  url: string;
  /** Base URL of the Twiggy server (REST + /api/eval/token), when known. */
  apiUrl?: string;
  isMock: boolean;
}

/** Resolves where the MCP server lives. Pure function of `env` (defaults to `process.env`). */
export function resolveMcpTarget(env: Env = process.env): McpTarget {
  const explicit = read(env, 'TWIGGY_MCP_URL', 'MCP_SERVER_URL');
  const api = read(env, 'TWIGGY_API_URL');
  if (explicit) {
    const url = stripTrailingSlash(explicit);
    const apiUrl = api
      ? stripTrailingSlash(api)
      : url.endsWith('/mcp')
        ? url.slice(0, -'/mcp'.length)
        : undefined;
    return { url, apiUrl, isMock: false };
  }
  if (api) {
    const apiUrl = stripTrailingSlash(api);
    return { url: `${apiUrl}/mcp`, apiUrl, isMock: false };
  }
  const mockPort = read(env, 'MOCK_MCP_PORT') ?? '4111';
  return { url: `http://localhost:${mockPort}/mcp`, isMock: true };
}

/** Calls the real `POST /api/eval/token` contract and returns the bearer token. */
export async function mintEvalToken(
  apiUrl: string,
  profile: UserProfile,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const res = await fetchImpl(`${stripTrailingSlash(apiUrl)}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      diet: profile.diet,
      allergens: profile.allergens,
      city: profile.city,
      // The contract requires a budget; 0 is not meaningful, so use a generous default when unset.
      budget: profile.budget ?? 2000,
    }),
  });
  if (!res.ok) throw new Error(`POST /api/eval/token failed: HTTP ${res.status}`);
  return EvalTokenResponseSchema.parse(await res.json()).token;
}

export interface ResolvedMcpConnection extends McpTarget {
  token: string;
  tokenSource: 'env' | 'minted';
}

/**
 * Resolves a REAL MCP connection (url + token) from env, or `undefined` if
 * no real target is configured (callers then fall back to the mock).
 * Throws if a target is configured but no token can be obtained.
 */
export async function resolveRealMcpConnection(
  profile: UserProfile,
  env: Env = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<ResolvedMcpConnection | undefined> {
  const target = resolveMcpTarget(env);
  if (target.isMock) return undefined;
  const envToken = read(env, 'TWIGGY_MCP_TOKEN', 'MCP_BEARER_TOKEN');
  if (envToken) return { ...target, token: envToken, tokenSource: 'env' };
  if (!target.apiUrl) {
    throw new Error(
      'A real MCP URL is configured but no token: set TWIGGY_MCP_TOKEN, or TWIGGY_API_URL so a dev token can be minted via /api/eval/token.',
    );
  }
  const token = await mintEvalToken(target.apiUrl, profile, fetchImpl);
  return { ...target, token, tokenSource: 'minted' };
}

export function getAgentConfig(env: Env = process.env): AgentConfig {
  return {
    simSpeed: Number(read(env, 'SIM_SPEED') ?? '30'),
    maxToolSteps: Number(read(env, 'AGENT_MAX_TOOL_STEPS') ?? '8'),
    maxUserMessages: Number(read(env, 'GENIE_MAX_USER_MESSAGES') ?? '50'),
  };
}
