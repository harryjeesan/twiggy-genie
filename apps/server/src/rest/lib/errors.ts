import type { ToolErrorCode } from '@twiggy/schemas';
import type { DomainErrorCode } from '@twiggy/domain';

/**
 * Thrown by service.ts, caught once at the REST route layer (routes/*.ts) and turned
 * into `{ code, message, hint }` JSON with an HTTP status from `statusForCode` below.
 * Structurally the same shape as apps/server/src/mcp/domain/types.ts's `DomainError`
 * (Team 2's), so the error-handling pattern on both sides of /mcp and /api/v1 matches.
 */
export class ServiceError extends Error {
  code: ToolErrorCode;
  hint: string;
  constructor(code: ToolErrorCode, message: string, hint: string) {
    super(message);
    this.code = code;
    this.hint = hint;
    this.name = 'ServiceError';
  }
}

/**
 * @twiggy/domain's `DomainErrorCode` is exactly @twiggy/schemas' `GuardrailRule`, a
 * subset of `ToolErrorCode`, so this is an identity at runtime; it exists only so the
 * compiler proves that subset relationship at every call site.
 */
export function toToolErrorCode(code: DomainErrorCode): ToolErrorCode {
  return code;
}

/** HTTP status for a REST error response. All guardrail/tool-error codes are 4xx. */
export function statusForCode(code: ToolErrorCode | 'UNAUTHORIZED'): 400 | 401 | 404 | 409 {
  switch (code) {
    case 'NOT_FOUND':
      return 404;
    case 'UNAUTHORIZED':
      return 401;
    // State conflicts: the request was well-formed but the resource's state forbids it.
    case 'ORDER_NOT_CANCELLABLE':
    case 'CONFIRMATION_INVALID':
    case 'CONFIRMATION_EXPIRED':
    case 'CONFIRMATION_CONSUMED':
    case 'CONFIRMATION_STALE':
      return 409;
    default:
      return 400;
  }
}
