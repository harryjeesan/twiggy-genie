/**
 * A structured tool error (`{code, message, hint}`) as the model should see
 * it. Lives in its own module so both `mcp-client.ts` and the confirmation
 * gate can use it without a circular import.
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
