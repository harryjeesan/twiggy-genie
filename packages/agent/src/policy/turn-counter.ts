/**
 * Caps clarifying questions to one per user request (docs/PLAN.md, "Ask
 * versus act"): "A turn counter in code allows one clarification per
 * request; after that it picks the best match and explains."
 *
 * "Request" here means one user message and everything the agent does in
 * response to it (which may span several tool-calling steps). The counter
 * resets whenever a new user message arrives.
 */
export interface TurnCounterState {
  /** Number of clarifying questions already asked for the current request. */
  clarificationsAskedThisRequest: number;
}

export function createTurnCounterState(): TurnCounterState {
  return { clarificationsAskedThisRequest: 0 };
}

export function resetForNewRequest(state: TurnCounterState): void {
  state.clarificationsAskedThisRequest = 0;
}

export function canAskClarifyingQuestion(state: TurnCounterState): boolean {
  return state.clarificationsAskedThisRequest < 1;
}

export function recordClarifyingQuestionAsked(state: TurnCounterState): void {
  state.clarificationsAskedThisRequest += 1;
}
