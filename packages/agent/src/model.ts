/**
 * Provider-agnostic model resolution (docs/PLAN.md: "LLM: Provider-agnostic
 * via AI SDK").
 *
 * Selection, all by env (keys are never hardcoded):
 *   - `GENIE_MODEL=<provider>:<model-id>` picks a provider explicitly,
 *     e.g. `anthropic:claude-sonnet-5-5` or `google:gemini-3.6-flash`.
 *     `GENIE_MODEL=stub` forces the deterministic stub even if keys exist.
 *   - Otherwise the first provider with a key wins: `ANTHROPIC_API_KEY`
 *     (default model `claude-sonnet-5-5`), then
 *     `GOOGLE_GENERATIVE_AI_API_KEY` (default `gemini-3.6-flash`).
 *   - `GENIE_MODEL_ID` overrides the default model id of whichever provider
 *     is picked.
 *   - `GENIE_FALLBACK_MODEL_ID` names a backup model on the same provider,
 *     used only when the primary is overloaded or rate limited (503/429)
 *     before anything was streamed. Defaults: `claude-haiku-5-5` and
 *     `gemini-3.5-flash-lite`. `none` turns the fallback off.
 *
 * `resolveLanguageModel()` returns `undefined` when nothing is configured;
 * `agent.ts` then drives the deterministic stub turn model instead.
 */
import type { LanguageModel } from 'ai';

export interface ResolvedModel {
  model: LanguageModel;
  provider: 'anthropic' | 'google';
  modelId: string;
  /** Backup on the same provider for overload / rate-limit errors, if any. */
  fallback?: LanguageModel;
  fallbackModelId?: string;
}

export const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-5-5';
export const DEFAULT_GOOGLE_MODEL = 'gemini-3.6-flash';
export const DEFAULT_ANTHROPIC_FALLBACK_MODEL = 'claude-haiku-5-5';
export const DEFAULT_GOOGLE_FALLBACK_MODEL = 'gemini-3.5-flash-lite';

type Env = Record<string, string | undefined>;

export interface ModelChoice {
  provider: 'anthropic' | 'google' | 'stub';
  modelId?: string;
}

/** Pure: which provider/model env selects (no imports, no network). Exported for tests. */
export function chooseModel(env: Env = process.env): ModelChoice {
  const explicit = env.GENIE_MODEL?.trim();
  if (explicit === 'stub') return { provider: 'stub' };
  const [explicitProvider, ...rest] = explicit ? explicit.split(':') : [];
  const explicitModelId = rest.join(':') || env.GENIE_MODEL_ID?.trim() || undefined;
  const hasAnthropic = Boolean(env.ANTHROPIC_API_KEY?.trim());
  const hasGoogle = Boolean(env.GOOGLE_GENERATIVE_AI_API_KEY?.trim());

  if (explicitProvider === 'anthropic') {
    return hasAnthropic
      ? { provider: 'anthropic', modelId: explicitModelId ?? DEFAULT_ANTHROPIC_MODEL }
      : { provider: 'stub' };
  }
  if (explicitProvider === 'google') {
    return hasGoogle
      ? { provider: 'google', modelId: explicitModelId ?? DEFAULT_GOOGLE_MODEL }
      : { provider: 'stub' };
  }
  if (hasAnthropic)
    return { provider: 'anthropic', modelId: explicitModelId ?? DEFAULT_ANTHROPIC_MODEL };
  if (hasGoogle) return { provider: 'google', modelId: explicitModelId ?? DEFAULT_GOOGLE_MODEL };
  return { provider: 'stub' };
}

/** Pure: the backup model id for a choice, or undefined (none configured, or same as primary). */
export function chooseFallbackModelId(
  choice: ModelChoice,
  env: Env = process.env,
): string | undefined {
  if (choice.provider === 'stub') return undefined;
  const configured = env.GENIE_FALLBACK_MODEL_ID?.trim();
  if (configured === 'none') return undefined;
  const id =
    configured ||
    (choice.provider === 'anthropic'
      ? DEFAULT_ANTHROPIC_FALLBACK_MODEL
      : DEFAULT_GOOGLE_FALLBACK_MODEL);
  return id === choice.modelId ? undefined : id;
}

async function tryProviders(env: Env): Promise<ResolvedModel | undefined> {
  const choice = chooseModel(env);
  const fallbackModelId = chooseFallbackModelId(choice, env);
  if (choice.provider === 'anthropic') {
    const { anthropic } = await import('@ai-sdk/anthropic'); // reads ANTHROPIC_API_KEY itself
    return {
      model: anthropic(choice.modelId!),
      provider: 'anthropic',
      modelId: choice.modelId!,
      fallback: fallbackModelId ? anthropic(fallbackModelId) : undefined,
      fallbackModelId,
    };
  }
  if (choice.provider === 'google') {
    const { google } = await import('@ai-sdk/google'); // reads GOOGLE_GENERATIVE_AI_API_KEY itself
    return {
      model: google(choice.modelId!),
      provider: 'google',
      modelId: choice.modelId!,
      fallback: fallbackModelId ? google(fallbackModelId) : undefined,
      fallbackModelId,
    };
  }
  return undefined;
}

let cached: Promise<ResolvedModel | undefined> | undefined;

/** Returns a real model if a provider key is configured, else `undefined` ("stub mode"). */
export function resolveLanguageModel(): Promise<ResolvedModel | undefined> {
  if (!cached) cached = tryProviders(process.env);
  return cached;
}

/** For tests: force re-resolution (env vars changed between tests). */
export function resetModelCache(): void {
  cached = undefined;
}
