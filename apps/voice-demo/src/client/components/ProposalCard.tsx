import React from "react";
import {
  CheckCircle2,
  XCircle,
  Clock,
  HelpCircle,
  RefreshCw,
} from "lucide-react";
import type { Proposal } from "../../shared/types.ts";
import { canUseVoiceApproval } from "../lib/voice-approval.ts";
import type { Copy } from "../lib/i18n.ts";

type ProposalCardProps = {
  proposal: Proposal;
  state: Proposal["state"];
  active: boolean;
  onlyPendingProposal: boolean;
  copy: Copy;
  busy: boolean;
  onDecide: (
    proposal: Proposal,
    decision: "approve" | "decline" | "retry" | "settle",
    outcome?: "done" | "not_done",
  ) => void;
};

function formatTermValue(val: unknown): string {
  if (val === null || val === undefined) return "—";
  if (typeof val === "string" || typeof val === "number") return String(val);
  if (typeof val === "boolean") return val ? "Yes" : "No";
  return JSON.stringify(val);
}

function humanizeKey(key: string): string {
  return key
    .replace(/_/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/^./, (c) => c.toUpperCase());
}

function stateLabel(state: Proposal["state"], copy: Copy): string {
  switch (state) {
    case "proposed":
      return copy.proposalPending;
    case "succeeded":
      return copy.proposalSucceeded;
    case "declined":
      return copy.proposalDeclined;
    case "expired":
    case "superseded":
      return copy.proposalExpired;
    case "refused":
      return copy.proposalFailed;
    case "uncertain":
      return copy.proposalUnknown;
  }
}

export function ProposalCard({
  proposal,
  state,
  active,
  onlyPendingProposal,
  copy,
  busy,
  onDecide,
}: ProposalCardProps): React.JSX.Element {
  const entries = Object.entries(proposal.terms);

  return (
    <div className={`proposal-card state-${state}`}>
      <div className="proposal-header">
        <div>
          <span className="proposal-company">{proposal.company.name}</span>
          <span className={`proposal-pill state-${state}`}>
            {state === "succeeded" && <CheckCircle2 size={13} />}
            {state === "declined" && <XCircle size={13} />}
            {state === "proposed" && <Clock size={13} />}
            {state === "uncertain" && <HelpCircle size={13} />}
            {stateLabel(state, copy)}
          </span>
        </div>
      </div>

      {proposal.summary && (
        <div className="proposal-summary">
          <span className="company-quote-tag">{copy.companyWordsLabel}</span>
          <p>{proposal.summary}</p>
        </div>
      )}

      {entries.length > 0 && (
        <dl className="proposal-terms">
          {entries.map(([key, value]) => (
            <div key={key} className="proposal-term-row">
              <dt>{proposal.labels?.[key] ?? humanizeKey(key)}</dt>
              <dd>{formatTermValue(value)}</dd>
            </div>
          ))}
        </dl>
      )}

      {proposal.result && <p className="proposal-result">{proposal.result}</p>}
      {proposal.informational && state === "uncertain" && (
        <p className="proposal-result">{copy.checkCompanyOutcome}</p>
      )}

      {active && state === "proposed" && (
        <>
          <div className="proposal-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy}
              onClick={() => onDecide(proposal, "approve")}
            >
              <CheckCircle2 size={15} />
              {copy.approve}
            </button>
            <button
              type="button"
              className="btn btn-danger-outline btn-sm"
              disabled={busy}
              onClick={() => onDecide(proposal, "decline")}
            >
              <XCircle size={15} />
              {copy.decline}
            </button>
          </div>
          <p className="proposal-voice-hint">
            {onlyPendingProposal && canUseVoiceApproval(proposal)
              ? copy.voiceApprovalHint(proposal)
              : copy.tapApprovalHint}
          </p>
        </>
      )}

      {active && state === "uncertain" && (
        <div className="proposal-actions">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={busy}
            onClick={() => onDecide(proposal, "retry")}
          >
            <RefreshCw size={14} />
            {copy.retry}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy}
            onClick={() => onDecide(proposal, "settle", "done")}
          >
            {copy.markDone}
          </button>
          <button
            type="button"
            className="btn btn-danger-outline btn-sm"
            disabled={busy}
            onClick={() => onDecide(proposal, "settle", "not_done")}
          >
            {copy.markNotDone}
          </button>
        </div>
      )}
    </div>
  );
}
