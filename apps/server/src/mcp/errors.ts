// Converts domain errors into MCP tool errors: structured {code, message,
// hint} as JSON text content, with isError: true, per PLAN.md's "Errors are
// structured ... and returned as tool errors" rule. This is what lets any
// client's model read the hint and try another dish, instead of the
// connection just dying.

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ToolErrorCode } from '@twiggy/schemas';
import { DomainError } from './domain/types.js';

/** Codes are typed to the canonical @twiggy/schemas vocabulary, so nothing ad hoc reaches the wire. */
export function toolError(code: ToolErrorCode, message: string, hint: string): CallToolResult {
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ code, message, hint }) }],
  };
}

/** Success result: `structuredContent` (validated against the tool's outputSchema)
 *  plus the same JSON as text, for clients that only read `content`. */
export function toolOk(data: object): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    structuredContent: data as Record<string, unknown>,
  };
}

/** Wrap a tool body so any DomainError (or unexpected throw) becomes a
 *  well-formed isError result instead of crashing the request. */
export async function guarded(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof DomainError) {
      return toolError(e.code, e.message, e.hint);
    }
    // eslint-disable-next-line no-console
    console.error('Unhandled MCP tool error:', e);
    // "INVALID_INPUT" is the closest fit in @twiggy/schemas' ToolErrorCode
    // vocabulary for an unanticipated failure; this branch should be
    // unreachable in practice (every expected failure throws DomainError).
    return toolError(
      'INVALID_INPUT',
      'Something went wrong handling this tool call.',
      'Retry; if this persists, report it.',
    );
  }
}
