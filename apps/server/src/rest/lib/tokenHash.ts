import { createHash, randomBytes } from 'node:crypto';

/** sha256 hex digest; only the hash is ever persisted (api_tokens.token_hash). */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** 256-bit random opaque bearer token, hex-encoded. Usable as the MCP bearer too. */
export function generateOpaqueToken(): string {
  return randomBytes(32).toString('hex');
}
