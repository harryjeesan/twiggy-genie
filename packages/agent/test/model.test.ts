import { describe, expect, it } from 'vitest';
import { chooseModel, DEFAULT_ANTHROPIC_MODEL, DEFAULT_GOOGLE_MODEL } from '../src/model';

describe('chooseModel (env-driven provider selection)', () => {
  it('falls back to the stub with no keys', () => {
    expect(chooseModel({})).toEqual({ provider: 'stub' });
  });
  it('prefers Anthropic when its key is set', () => {
    expect(chooseModel({ ANTHROPIC_API_KEY: 'k', GOOGLE_GENERATIVE_AI_API_KEY: 'g' })).toEqual({
      provider: 'anthropic',
      modelId: DEFAULT_ANTHROPIC_MODEL,
    });
    expect(DEFAULT_ANTHROPIC_MODEL).toBe('claude-sonnet-5-5');
  });
  it('uses Google when only its key is set', () => {
    expect(chooseModel({ GOOGLE_GENERATIVE_AI_API_KEY: 'g' })).toEqual({
      provider: 'google',
      modelId: DEFAULT_GOOGLE_MODEL,
    });
  });
  it('honours GENIE_MODEL provider:model and GENIE_MODEL_ID', () => {
    expect(
      chooseModel({
        GENIE_MODEL: 'google:gemini-x',
        ANTHROPIC_API_KEY: 'k',
        GOOGLE_GENERATIVE_AI_API_KEY: 'g',
      }),
    ).toEqual({
      provider: 'google',
      modelId: 'gemini-x',
    });
    expect(chooseModel({ ANTHROPIC_API_KEY: 'k', GENIE_MODEL_ID: 'claude-other' })).toEqual({
      provider: 'anthropic',
      modelId: 'claude-other',
    });
  });
  it('explicit provider without its key, or GENIE_MODEL=stub, means stub', () => {
    expect(chooseModel({ GENIE_MODEL: 'anthropic:x', GOOGLE_GENERATIVE_AI_API_KEY: 'g' })).toEqual({
      provider: 'stub',
    });
    expect(chooseModel({ GENIE_MODEL: 'stub', ANTHROPIC_API_KEY: 'k' })).toEqual({
      provider: 'stub',
    });
  });
});
