import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type {
  AgentMessage,
  ConversationState,
  Proposal,
} from "../../shared/types.ts";
import { COPY } from "../lib/i18n.ts";
import { proposalRef } from "../lib/voice-approval.ts";
import { TranscriptFeed } from "./TranscriptFeed.tsx";

const copy = COPY.en;
const now = 10_000;
const proposal: Proposal = {
  id: "op",
  company: { origin: "https://example.org", name: "Sample" },
  revision: "r2",
  spoken: "Review the updated terms",
  terms: { amount: 25 },
  state: "proposed",
  expiresAt: new Date(now + 1_000).toISOString(),
};
const message = (text: string, p: Proposal): AgentMessage => ({
  from: "agent",
  text,
  proposals: [proposalRef(p)],
});
const current = message("New amount 25", proposal);
const old = message("Old amount 10", { ...proposal, revision: "r1" });
const otherCompany = message("Another company", {
  ...proposal,
  company: { ...proposal.company, origin: "https://other.example" },
});

function feed(fields: Partial<ConversationState> = {}, time = now): string {
  const conversation: ConversationState = {
    id: "conv",
    active: true,
    companies: [
      {
        ...proposal.company,
        url: proposal.company.origin,
        signedIn: true,
        signingIn: false,
        accessLost: false,
        consentVersion: 1,
        direct: { open: false, invitation: null },
      },
    ],
    removed: [],
    proposals: [proposal],
    messages: [current],
    ...fields,
  };
  return renderToStaticMarkup(
    <TranscriptFeed
      copy={copy}
      conversation={conversation}
      now={time}
      messages={conversation.messages}
      partialTranscript=""
      liveTrace={[]}
      streamingText=""
      pendingSignIn={null}
      resolveSignInUrl={(url) => url}
      busy={false}
      onChoose={() => {}}
      onDecideProposal={() => {}}
      onDismissSignIn={() => {}}
    />,
  );
}

it("attaches current terms and actions only to the matching company, ID and revision", () => {
  const otherId = message("Another ID", { ...proposal, id: "other-op" });
  const html = feed({ messages: [otherCompany, otherId, old, current] });
  const [history, latest] = html.split("New amount 25");
  expect(history).toContain("Old amount 10");
  expect(history).not.toContain("proposal-card");
  expect(latest).toContain("<dd>25</dd>");
  expect(latest).toContain("proposal-actions");
});

it("shows unreferenced current terms separately, without stale choice buttons", () => {
  const staleChoice = {
    label: "Approve old terms",
    answer: { approve: old.proposals![0]! },
  };
  const html = feed({ messages: [{ ...old, choices: [staleChoice] }] });
  expect(html).toContain(
    'Old amount 10</p></div></div><div class="proposal-card',
  );
  expect(html).toContain("proposal-actions");
  expect(html).not.toContain("Approve old terms");
});

it("keeps history readable but suppresses both proposal and choice actions when ended", () => {
  for (const state of ["proposed", "uncertain"] as const) {
    const html = feed({
      active: false,
      proposals: [{ ...proposal, state }],
      messages: [
        {
          ...current,
          choices: [{ label: "Continue", answer: { resume: "saved" } }],
        },
      ],
    });
    expect(html).toContain("<dd>25</dd>");
    expect(html).not.toContain("proposal-actions");
    expect(html).not.toContain("proposal-voice-hint");
    expect(html).not.toContain("choices-row");
  }
});

it("marks timed-out terms expired without hiding retry or settlement for an unknown outcome", () => {
  const expires = Date.parse(proposal.expiresAt);
  const html = feed(
    {
      messages: [
        {
          ...current,
          choices: [
            {
              label: "Approve terms",
              answer: { approve: proposalRef(proposal) },
            },
          ],
        },
      ],
    },
    expires,
  );
  expect(html).toContain("proposal-card state-expired");
  expect(html).not.toContain("proposal-actions");
  expect(html).not.toContain("choices-row");
  const uncertain = feed(
    { proposals: [{ ...proposal, state: "uncertain" }] },
    expires,
  );
  expect(uncertain).toContain("proposal-card state-uncertain");
  expect(uncertain).toContain(copy.retry);
  expect(uncertain).toContain(copy.markDone);
  expect(uncertain).toContain(copy.markNotDone);
});
