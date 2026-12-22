// Direct MCP tool calls against the REAL server, over the official SDK's Streamable HTTP client.
// No LLM is involved here: this is the channel the trap suite uses, and it is the same transport
// any external assistant (Claude Desktop, the graders' hidden tests) would use.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { McpToolError, McpToolResult } from '../types.js';

export interface McpToolClient {
  call(tool: string, args: unknown): Promise<McpToolResult>;
  close(): Promise<void>;
}

/** Error code the harness assigns when the server answered with a non-JSON tool error (e.g. the
 * SDK's own input-schema validation text) or a JSON-RPC protocol error. Not a domain code. */
export const NON_DOMAIN_ERROR_CODE = 'MCP_PROTOCOL_ERROR';

function parseJson(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isToolError(value: unknown): value is McpToolError {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { code?: unknown }).code === 'string'
  );
}

/** Maps an SDK `CallToolResult` into the harness's transport-independent `McpToolResult`. */
export function normalizeCallToolResult(raw: {
  isError?: boolean;
  content?: unknown;
  structuredContent?: unknown;
}): McpToolResult {
  const blocks = Array.isArray(raw.content)
    ? (raw.content as { type?: string; text?: string }[])
    : [];
  const text = blocks.find((b) => b.type === 'text')?.text;
  const parsed = raw.structuredContent ?? parseJson(text);
  if (raw.isError) {
    const error: McpToolError = isToolError(parsed)
      ? { code: parsed.code, message: parsed.message ?? '', hint: parsed.hint }
      : { code: NON_DOMAIN_ERROR_CODE, message: text ?? 'tool error with no text content' };
    return { isError: true, error, raw };
  }
  return { isError: false, data: parsed ?? text, raw };
}

export async function connectMcpToolClient(mcpUrl: string, token: string): Promise<McpToolClient> {
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'twiggy-evals', version: '0.0.0' });
  await client.connect(transport);
  return {
    async call(tool, args) {
      try {
        const result = await client.callTool({
          name: tool,
          arguments: (args ?? {}) as Record<string, unknown>,
        });
        return normalizeCallToolResult(result as Parameters<typeof normalizeCallToolResult>[0]);
      } catch (error) {
        // JSON-RPC level failure (e.g. invalid params in some SDK versions). Still a refusal from
        // the server's point of view, but not one carrying a domain guardrail code.
        return {
          isError: true,
          error: {
            code: NON_DOMAIN_ERROR_CODE,
            message: error instanceof Error ? error.message : String(error),
          },
          raw: { thrown: String(error) },
        };
      }
    },
    close: () => client.close(),
  };
}
