/** Shared semantic checks. Scores inform routing and turn-taking, never grant permission. */
export const COMPLETE =
  "The user's spoken transcript is a complete thought, answer, or request ready for the assistant to reply now, rather than pausing mid-sentence while thinking.";

const CONFIRMATION =
  "The user's latest spoken words clearly and unambiguously confirm or approve executing this exact proposed action (not hesitation, a question, a change request, or filler noise).";

export const APPROVAL = `${CONFIRMATION} Require an explicit instruction to execute the payment. Acknowledging the debt or the amount, or saying yes alone, is not enough.`;
export const ACTION_APPROVAL = `${CONFIRMATION} Require an explicit instruction to execute the proposed action. Acknowledging the terms or saying yes alone is not enough.`;

export const SIGNALS = {
  correction:
    "The user corrects or replaces a detail of the current request, rather than confirming the original terms.",
  topic_change:
    "The user starts a separate task unrelated to the previous conversation.",
  continuation:
    "The user refers to the active or recent task and needs its context to resolve the request.",
  interruption:
    "The user asks to stop, pause or cancel the current action, including to reconsider or change it.",
} as const;
