/**
 * TEST ONLY: fixtures for testing channels and routes against
 * `@poppy-lab/pap-agent`. Do not import from production code.
 */
export * from "./company-fixture";
export * from "./reading-fixture";
export * from "./routing-fixture";
export * from "./webauthn-fixture";
export * from "./backend-contract";
/** A standing instruction kept as a channel's request would have set it. */
export {
  loadStandingInstruction,
  recentAgentApprovals,
  recordAgentApproval,
  saveStandingInstruction,
} from "./standing-instruction-store";
