/** Browser entry. Keep grants, persistence, HTTP handlers and models out of
 * the value graph. A view or reference never confers execution authority. */
export { agentStep, type AgentStep } from "./agent-steps";
export { directView } from "./direct-state";
export { hideLinkSecrets } from "./link-display";
export { isLanguage, type Language } from "./language";
export {
  isOperationState,
  waitsAgain,
  needsYou,
  type ReviewOperation,
  type OperationState,
} from "./operation-presentation";
export type { ApprovalAnswer } from "./auto-approval";
export type { Instruction } from "./standing-instructions";
export type { ProposalRef } from "./approval-question";
export type { ShownSkill, ShownTask } from "./shown-tasks";
export type { TranscriptEntry } from "./transcript";
