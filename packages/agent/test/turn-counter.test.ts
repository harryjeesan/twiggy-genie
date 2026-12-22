import { describe, expect, it } from 'vitest';
import {
  canAskClarifyingQuestion,
  createTurnCounterState,
  recordClarifyingQuestionAsked,
  resetForNewRequest,
} from '../src/policy/turn-counter';

describe('turn counter', () => {
  it('allows exactly one clarifying question per request', () => {
    const state = createTurnCounterState();
    expect(canAskClarifyingQuestion(state)).toBe(true);
    recordClarifyingQuestionAsked(state);
    expect(canAskClarifyingQuestion(state)).toBe(false);
  });

  it('resets when a new request starts', () => {
    const state = createTurnCounterState();
    recordClarifyingQuestionAsked(state);
    expect(canAskClarifyingQuestion(state)).toBe(false);
    resetForNewRequest(state);
    expect(canAskClarifyingQuestion(state)).toBe(true);
  });
});
