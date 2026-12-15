import React, { useEffect, useRef } from "react";
import {
  ExternalLink,
  Building2,
  Sparkles,
  User,
  Wrench,
  Globe,
  CheckCircle2,
  AlertCircle,
  Loader2,
  ChevronRight,
} from "lucide-react";
import type {
  AgentMessage,
  Answer,
  ConversationState,
  Proposal,
  SignInLink,
  ToolTraceStep,
} from "../../shared/types.ts";
import type { Copy } from "../lib/i18n.ts";
import { ProposalCard } from "./ProposalCard.tsx";
import {
  canChooseAnswer,
  canDecideProposal,
  findProposal,
  pendingVoiceProposal,
  proposalStateAt,
  proposalRef,
} from "../lib/voice-approval.ts";

const revisionKey = (p: Proposal) =>
  JSON.stringify([p.company.origin, p.id, p.revision]);

type TranscriptFeedProps = {
  copy: Copy;
  messages: AgentMessage[];
  conversation: ConversationState | null;
  now: number;
  partialTranscript: string;
  liveTrace: ToolTraceStep[];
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

function formatJsonPreview(value: unknown): string {
  try {
    const str = JSON.stringify(value, null, 2);
    return str.length > 900 ? `${str.slice(0, 900)}\n…` : str;
  } catch {
    return String(value);
  }
}

function TraceBlock({
  steps,
  live = false,
}: {
  steps: ToolTraceStep[];
  live?: boolean;
}): React.JSX.Element {
  const totalMs = steps.reduce((acc, s) => acc + (s.durationMs ?? 0), 0);
  const summaryLabel = live
    ? (steps[steps.length - 1]?.label ?? "Running tool…")
    : steps.length === 1
      ? `${steps[0]!.label}${totalMs > 0 ? ` · ${totalMs} ms` : ""}`
      : `${steps.length} steps (${steps.map((s) => s.tool).join(", ")})${totalMs > 0 ? ` · ${totalMs} ms` : ""}`;

  return (
    <details className={`trace-disclosure ${live ? "live" : ""}`} open={live}>
      <summary className="trace-summary">
        {live ? (
          <Loader2 size={13} className="spin" />
        ) : steps.some((s) => s.tool === "web_search") ? (
          <Globe size={13} />
        ) : (
          <Wrench size={13} />
        )}
        <span className="trace-summary-text">{summaryLabel}</span>
        <ChevronRight size={13} className="trace-chevron" />
      </summary>
      <div className="trace-body">
        {steps.map((step) => (
          <div key={step.id} className={`trace-step status-${step.status}`}>
            <div className="trace-step-head">
              <span className="trace-tool-pill">
                {step.status === "running" && (
                  <Loader2 size={11} className="spin" />
                )}
                {step.status === "done" && <CheckCircle2 size={11} />}
                {step.status === "error" && <AlertCircle size={11} />}
                {step.tool}
              </span>
              <span className="trace-step-label">{step.label}</span>
              {step.durationMs !== undefined && (
                <span className="trace-ms">{step.durationMs} ms</span>
              )}
            </div>

            {step.nestedSteps && step.nestedSteps.length > 0 && (
              <ul className="trace-nested">
                {step.nestedSteps.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            )}

            {step.sources && step.sources.length > 0 && (
              <div className="trace-sources">
                {step.sources.map((src, i) => (
                  <a
                    key={i}
                    href={src.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="trace-source-link"
                  >
                    <ExternalLink size={11} />
                    <span>{src.title}</span>
                  </a>
                ))}
              </div>
            )}

            {step.input !== undefined && (
              <div className="trace-io">
                <span className="trace-io-label">Input</span>
                <pre>{formatJsonPreview(step.input)}</pre>
              </div>
            )}

            {step.output !== undefined && (
              <div className="trace-io">
                <span className="trace-io-label">Output</span>
                <pre>{formatJsonPreview(step.output)}</pre>
              </div>
            )}
          </div>
        ))}
      </div>
    </details>
  );
}

export function TranscriptFeed({
  copy,
  messages,
  conversation,
  now,
  partialTranscript,
  liveTrace,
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
  }, [
    messages.length,
    partialTranscript,
    liveTrace.length,
    streamingText,
    pendingSignIn,
  ]);

  const proposals = conversation?.proposals ?? [];
  const active = conversation?.active ?? false;
  const onlyPendingProposal = pendingVoiceProposal(conversation, now);
  const canAct = (p: Proposal) =>
    !!conversation &&
    canDecideProposal(
      conversation,
      conversation.id,
      proposalRef(p),
      p.state === "uncertain" ? "settle" : "approve",
      now,
    );

  // Track which exact revisions were rendered inline with a message.
  const shownProposalKeys = new Set<string>();

  if (
    messages.length === 0 &&
    proposals.length === 0 &&
    !streamingText &&
    !partialTranscript &&
    liveTrace.length === 0
  ) {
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
            const found = findProposal(proposals, ref);
            if (found) shownProposalKeys.add(revisionKey(found));
            return found;
          })
          .filter((p): p is Proposal => p !== undefined);

        const choices =
          isLast && conversation
            ? (msg.choices ?? []).filter(({ answer }) =>
                canChooseAnswer(conversation, conversation.id, answer, now),
              )
            : [];

        const traceSteps: ToolTraceStep[] =
          msg.trace ??
          (msg.steps && msg.steps.length > 0
            ? [
                {
                  id: `poppy-${idx}`,
                  tool: msg.company?.name ?? "poppy",
                  label: `${msg.steps.length} step${msg.steps.length === 1 ? "" : "s"} at ${msg.company?.name ?? "Poppy"}`,
                  status: "done",
                  nestedSteps: msg.steps.map((s) => s.text),
                  ...(msg.data ? { output: msg.data } : {}),
                },
              ]
            : []);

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

            {traceSteps.length > 0 && <TraceBlock steps={traceSteps} />}

            <div className={`msg-bubble from-${msg.from}`}>
              <p className="msg-text">{msg.text}</p>
            </div>

            {inlineProposals.map((proposal) => (
              <ProposalCard
                key={revisionKey(proposal)}
                proposal={proposal}
                state={proposalStateAt(proposal, now)}
                active={canAct(proposal)}
                onlyPendingProposal={proposal === onlyPendingProposal}
                copy={copy}
                busy={busy}
                onDecide={onDecideProposal}
              />
            ))}

            {choices.length > 0 && (
              <div className="choices-row">
                {choices.map((choice, cIdx) => (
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
            (proposalStateAt(p, now) === "proposed" ||
              p.state === "uncertain") &&
            !shownProposalKeys.has(revisionKey(p)),
        )
        .map((proposal) => (
          <ProposalCard
            key={`orphan-${revisionKey(proposal)}`}
            proposal={proposal}
            state={proposalStateAt(proposal, now)}
            active={canAct(proposal)}
            onlyPendingProposal={proposal === onlyPendingProposal}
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

      {liveTrace.length > 0 && (
        <div className="msg-row from-agent">
          <TraceBlock steps={liveTrace} live />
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

      {active && pendingSignIn && (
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
