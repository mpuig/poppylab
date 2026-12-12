import React, { useEffect, useRef } from "react";
import { ExternalLink, Building2, Sparkles, User } from "lucide-react";
import type {
  AgentMessage,
  Answer,
  Proposal,
  SignInLink,
} from "../../shared/types.ts";
import type { Copy } from "../lib/i18n.ts";
import { ProposalCard } from "./ProposalCard.tsx";

type TranscriptFeedProps = {
  copy: Copy;
  messages: AgentMessage[];
  proposals: Proposal[];
  partialTranscript: string;
  streamingText: string;
  pendingSignIn: SignInLink | null;
  resolveSignInUrl: (url: string) => string;
  busy: boolean;
  onChoose: (answer: Answer) => void;
  onDecideProposal: (
    proposal: Proposal,
    decision: "approve" | "decline" | "retry" | "settle",
    outcome?: "done" | "not_done",
  ) => void;
  onDismissSignIn: () => void;
};

export function TranscriptFeed({
  copy,
  messages,
  proposals,
  partialTranscript,
  streamingText,
  pendingSignIn,
  resolveSignInUrl,
  busy,
  onChoose,
  onDecideProposal,
  onDismissSignIn,
}: TranscriptFeedProps): React.JSX.Element {
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, partialTranscript, streamingText, pendingSignIn]);

  const findProposal = (company: string, id: string): Proposal | undefined =>
    proposals.find((p) => p.id === id && p.company.origin === company);

  // Track which proposals were rendered inline with a message
  const shownProposalKeys = new Set<string>();

  if (messages.length === 0 && !streamingText && !partialTranscript) {
    return (
      <div className="transcript-empty">
        <Sparkles size={22} />
        <p>{copy.emptyTranscript}</p>
      </div>
    );
  }

  return (
    <div className="transcript-list" role="log" aria-live="polite">
      {messages.map((msg, idx) => {
        const isLast = idx === messages.length - 1;
        const prev = idx > 0 ? messages[idx - 1] : undefined;
        const hideHeader =
          msg.from === "agent" &&
          prev?.from === "agent" &&
          prev.company?.origin === msg.company?.origin &&
          !(prev.proposals && prev.proposals.length > 0);
        const inlineProposals = (msg.proposals ?? [])
          .map((ref) => {
            const found = findProposal(ref.company, ref.proposal);
            if (found) {
              shownProposalKeys.add(`${found.company.origin}::${found.id}`);
            }
            return found;
          })
          .filter((p): p is Proposal => p !== undefined);

        return (
          <div
            key={msg.id ?? `msg-${idx}`}
            className={`msg-row from-${msg.from}${hideHeader ? " continuation" : ""}`}
          >
            {!hideHeader && (
              <div className="msg-meta">
                {msg.from === "user" && (
                  <>
                    <User size={13} />
                    <span>{copy.roleUser}</span>
                  </>
                )}
                {msg.from === "agent" && (
                  <>
                    <Sparkles size={13} />
                    <span>{copy.roleAgent}</span>
                    {msg.company && (
                      <span className="msg-company-tag">
                        {msg.company.name}
                      </span>
                    )}
                  </>
                )}
                {msg.from === "company" && (
                  <>
                    <Building2 size={13} />
                    <span>{msg.company?.name ?? copy.roleCompany}</span>
                    <span className="company-quote-tag">
                      {copy.companyWordsLabel}
                    </span>
                  </>
                )}
              </div>
            )}

            <div className={`msg-bubble from-${msg.from}`}>
              <p className="msg-text">{msg.text}</p>
            </div>

            {inlineProposals.map((proposal) => (
              <ProposalCard
                key={`${proposal.company.origin}-${proposal.id}-${proposal.revision}`}
                proposal={proposal}
                copy={copy}
                busy={busy}
                onDecide={onDecideProposal}
              />
            ))}

            {isLast && msg.choices && msg.choices.length > 0 && (
              <div className="choices-row">
                {msg.choices.map((choice, cIdx) => (
                  <button
                    key={cIdx}
                    type="button"
                    className="choice-chip"
                    disabled={busy}
                    onClick={() => onChoose(choice.answer)}
                  >
                    {choice.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}

      {/* Any pending proposals not attached to a specific message */}
      {proposals
        .filter(
          (p) =>
            (p.state === "proposed" || p.state === "uncertain") &&
            !shownProposalKeys.has(`${p.company.origin}::${p.id}`),
        )
        .map((proposal) => (
          <ProposalCard
            key={`orphan-${proposal.company.origin}-${proposal.id}`}
            proposal={proposal}
            copy={copy}
            busy={busy}
            onDecide={onDecideProposal}
          />
        ))}

      {partialTranscript && (
        <div className="msg-row from-user partial">
          <div className="msg-meta">
            <User size={13} />
            <span>{copy.roleUser}…</span>
          </div>
          <div className="msg-bubble from-user partial">
            <p className="msg-text">{partialTranscript}</p>
          </div>
        </div>
      )}

      {streamingText && (
        <div className="msg-row from-agent streaming">
          <div className="msg-meta">
            <Sparkles size={13} />
            <span>{copy.roleAgent}</span>
          </div>
          <div className="msg-bubble from-agent">
            <p className="msg-text">{streamingText}</p>
          </div>
        </div>
      )}

      {pendingSignIn && (
        <div className="signin-banner">
          <div className="signin-banner-text">
            <strong>{copy.openSignInLink}</strong>
            <p>{copy.signInLinkHint}</p>
          </div>
          <div className="signin-banner-actions">
            <a
              className="btn btn-primary btn-sm"
              href={resolveSignInUrl(pendingSignIn.url)}
              target="_blank"
              rel="noopener noreferrer"
              onClick={onDismissSignIn}
            >
              <ExternalLink size={14} />
              {copy.openSignInLink}
            </a>
          </div>
        </div>
      )}

      <div ref={bottomRef} />
    </div>
  );
}
