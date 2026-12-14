import {
  findProposal,
  ProposalReconciler,
  proposalRef,
} from "@poppy-lab/pap-channel";
import type {
  AgentEvent,
  ConversationState,
  Proposal,
} from "../../shared/types.ts";
import { applyAgentEvent } from "./poppy-client.ts";
import { withVoiceProposalExpiry } from "./voice-approval.ts";

/** Mutation replies inform the proposal gate; only ordered SSE owns the transcript. */
export class VoiceConversationView {
  private raw: ConversationState;
  private proposals = new ProposalReconciler<Proposal>();
  private shown: ConversationState;

  constructor(state: ConversationState) {
    this.raw = state;
    this.shown = this.observeProposals();
  }

  get state(): ConversationState {
    return this.shown;
  }

  get authoritative(): ConversationState {
    return this.raw;
  }

  receive(event: AgentEvent): ConversationState | undefined {
    if (!this.raw.active) return;
    const next = applyAgentEvent(this.raw, withVoiceProposalExpiry(event));
    if (!next || next.id !== this.raw.id) return;
    if (
      !next.active ||
      event.type === "signout" ||
      event.type === "access.lost" ||
      event.type === "company.removed" ||
      this.raw.companies.some((company) => {
        const updated = next.companies.find((c) => c.origin === company.origin);
        return (
          !updated ||
          (company.signedIn && !updated.signedIn) ||
          company.consentVersion !== updated.consentVersion
        );
      }) ||
      ((event.type === "state" || event.type === "messages.replaced") &&
        this.raw.proposals.some(
          (p) =>
            !next.proposals.some(
              (n) =>
                n.id === p.id &&
                n.company.origin === p.company.origin &&
                n.informational === p.informational,
            ),
        ))
    ) {
      this.proposals = new ProposalReconciler();
    }
    this.raw = next;
    return (this.shown = this.observeProposals());
  }

  beginMutation(): (
    result: ConversationState,
  ) => ConversationState | undefined {
    const reconciler = this.proposals;
    const ticket = reconciler.beginMutation();
    return (result) => {
      if (
        reconciler !== this.proposals ||
        !this.raw.active ||
        !result.active ||
        result.id !== this.raw.id
      )
        return;
      const proposals = ticket.publish(result.proposals);
      this.shown = this.project(proposals, result.proposals);
      return this.shown;
    };
  }

  private observeProposals(): ConversationState {
    const removed = this.raw.removed
      .filter(
        (company) =>
          !this.raw.companies.some((c) => c.origin === company.origin),
      )
      .map((company) => company.origin);
    return this.project(this.proposals.observe(this.raw.proposals, removed));
  }

  private project(
    proposals: Proposal[],
    reply: Proposal[] = [],
  ): ConversationState {
    // The SDK compares decision state and revision. A move to former can keep
    // both unchanged; once observed, do not give that exact card authority
    // again while the ordered stream catches up.
    const evidence = [...reply, ...(this.shown?.proposals ?? [])].filter(
      (p) => p.informational,
    );
    return {
      ...this.raw,
      proposals: proposals.map((p) => {
        if (p.informational) return p;
        const former = findProposal(evidence, proposalRef(p));
        if (former) return former;
        // Removal can arrive before the server's redacted proposal frame.
        if (
          p.state === "uncertain" &&
          this.raw.removed.some((c) => c.origin === p.company.origin) &&
          !this.raw.companies.some((c) => c.origin === p.company.origin)
        ) {
          return {
            id: p.id,
            revision: p.revision,
            company: p.company,
            state: p.state,
            expiresAt: p.expiresAt,
            ...(p.changedAt === undefined ? {} : { changedAt: p.changedAt }),
            informational: true,
            spoken: "",
            terms: {},
          };
        }
        return p;
      }),
    };
  }
}
