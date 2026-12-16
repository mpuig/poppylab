export { abortable, composeAbortSignals } from "./cancellation.ts";
export { ChannelSession } from "./lifecycle.ts";
export type {
  ChannelWork,
  ConversationPhase,
  ConversationReplacement,
  ConversationWork,
  RestoreWork,
} from "./lifecycle.ts";
export {
  canDecideProposal,
  findProposal,
  hasPendingProposal,
  isPendingProposal,
  proposalRef,
  ProposalReconciler,
} from "./proposals.ts";
export type {
  ChannelProposal,
  ProposalAction,
  ProposalPresence,
  ProposalRef,
} from "./proposals.ts";
export {
  decisionRecovery,
  decisionRecoveryState,
  retryNeedsReview,
} from "./decision-recovery.ts";
export type { DecisionRecovery } from "./decision-recovery.ts";
export { ConsentContinuation, consentProgress } from "./consent.ts";
export type {
  ConsentBaseline,
  ConsentObservation,
  ContinuationOffer,
} from "./consent.ts";
export { PendingReader } from "./pending-reader.ts";
export type { PendingRead } from "./pending-reader.ts";
export {
  isAnswerDelta,
  deltaSequence,
  type AnswerDelta,
} from "./answer-delta.ts";
export {
  activeCooldown,
  holdEvidence,
  type DecisionHold,
} from "./decision-hold.ts";
export { readTerminalEvent } from "./terminal-event.ts";
export type { TerminalEvent } from "./terminal-event.ts";
