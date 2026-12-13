import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConversationState, Proposal } from "../../shared/types.ts";
import {
  canAutoContinue,
  canSendConversationMessage,
  includePendingProposals,
  isVoiceApprovalEligible,
  proposalKey,
  voiceDecisionProblem,
} from "./voice-approval.ts";

const proposal: Proposal = {
  id: "op_hash",
  revision: "rev",
  company: { name: "Juniper", origin: "https://grocery-demo.poppylab.dev" },
  terms: {
    kind: "delivery",
    delivery_id: "delivery_001",
    from: "Tuesday",
    to: "Saturday",
    delivery_version: 1,
    fee_cents: 0,
    currency: "USD",
  },
  spoken: "Move your recurring delivery from Tuesday to Saturday at no charge.",
  state: "proposed",
  expiresAt: "2030-01-01",
};
const settings = {
  proposal,
  decision: "approve" as const,
  text: "I approve moving my recurring delivery to Saturday.",
  current: () => true,
  useJev: false,
  jevKey: "ts_byok",
};

afterEach(() => vi.unstubAllGlobals());

describe("voice proposal authorization", () => {
  it("allows only exact zero-fee demo delivery moves", () => {
    expect(isVoiceApprovalEligible(proposal)).toBe(true);
    for (const terms of [
      { ...proposal.terms, fee_cents: 1 },
      { ...proposal.terms, kind: "payment" },
      { ...proposal.terms, total_cents: 100 },
      { ...proposal.terms, to: "Sunday" },
    ])
      expect(isVoiceApprovalEligible({ ...proposal, terms })).toBe(false);
    expect(
      isVoiceApprovalEligible({
        ...proposal,
        company: { ...proposal.company, origin: "https://other.example" },
      }),
    ).toBe(false);
  });

  it("demands fresh, explicit and exact words even with Jev off", async () => {
    expect(await voiceDecisionProblem(settings)).toBeUndefined();
    expect(
      await voiceDecisionProblem({
        ...settings,
        text: "Apruebo cambiar mi entrega recurrente al sábado.",
      }),
    ).toBeUndefined();
    for (const text of [
      "yes",
      "uh huh",
      "I approve moving my recurring delivery to Saturday?",
      "No, I approve moving my recurring delivery to Saturday",
      "I approve moving my recurring delivery to Thursday",
      `${settings.text} Wait, change it to Tuesday.`,
    ]) {
      expect(await voiceDecisionProblem({ ...settings, text })).toBe(
        "explicit",
      );
    }
    expect(await voiceDecisionProblem({ ...settings, text: undefined })).toBe(
      "tap",
    );
    expect(
      await voiceDecisionProblem({ ...settings, current: () => false }),
    ).toBe("tap");
  });

  it.each([false, true])(
    "requires a tap for oversized confirmation or proposal (Jev: %s)",
    async (useJev) => {
      const fetchMock = vi.fn<typeof fetch>();
      vi.stubGlobal("fetch", fetchMock);
      const exclusion =
        " Additional terms or a correction not visible in a clipped prefix.".repeat(
          10,
        );
      expect(
        await voiceDecisionProblem({
          ...settings,
          useJev,
          text: settings.text + exclusion,
        }),
      ).toBe("tap");
      expect(
        await voiceDecisionProblem({
          ...settings,
          useJev,
          proposal: { ...proposal, spoken: proposal.spoken + exclusion },
        }),
      ).toBe("tap");
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("treats an enabled check as a veto; error, malformed, disabled and stale results require a tap", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
    const enabled = { ...settings, useJev: true };
    fetchMock.mockResolvedValueOnce(
      Response.json({ enabled: true, approved: true, probability: 0.9 }),
    );
    expect(await voiceDecisionProblem(enabled)).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/jev/verify-approval",
      expect.objectContaining({
        headers: expect.objectContaining({ "x-typesafe-api-key": "ts_byok" }),
      }),
    );
    fetchMock.mockResolvedValueOnce(
      Response.json({ enabled: true, approved: false, probability: 0.4 }),
    );
    expect(await voiceDecisionProblem(enabled)).toBe("explicit");
    for (const verdict of [
      { enabled: false, approved: true },
      { enabled: true, approved: true },
      { enabled: true, approved: true, probability: 0.3 },
    ]) {
      fetchMock.mockResolvedValueOnce(Response.json(verdict));
      expect(await voiceDecisionProblem(enabled)).toBe("tap");
    }
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 502 }));
    expect(await voiceDecisionProblem(enabled)).toBe("tap");
    fetchMock.mockRejectedValueOnce(
      new DOMException("timeout", "TimeoutError"),
    );
    expect(await voiceDecisionProblem(enabled)).toBe("tap");
    let current = true;
    fetchMock.mockImplementationOnce(async () => {
      current = false;
      return Response.json({
        enabled: true,
        approved: true,
        probability: 0.95,
      });
    });
    expect(
      await voiceDecisionProblem({ ...enabled, current: () => current }),
    ).toBe("tap");
  });

  it("blocks queued turns before SSE catches up without replaying messages or reviving decided proposals", () => {
    const current: ConversationState = {
      id: "conv",
      active: true,
      companies: [],
      removed: [],
      messages: [],
      proposals: [],
    };
    const result: ConversationState = {
      ...current,
      messages: [{ from: "agent", text: "Confirm?" }],
      proposals: [proposal],
    };
    const pending = includePendingProposals(current, result);
    expect(canSendConversationMessage(pending, current.id)).toBe(false);
    expect(pending?.messages).toEqual([]);
    expect(includePendingProposals(pending, result)).toBe(pending);
    const decided: ConversationState = {
      ...current,
      proposals: [{ ...proposal, state: "succeeded" }],
    };
    expect(includePendingProposals(decided, result)).toBe(decided);
    expect(includePendingProposals(current, { ...result, id: "other" })).toBe(
      current,
    );
  });

  it("blocks message and auto-answer bypasses and binds approval to one conversation and revision", () => {
    const state: ConversationState = {
      id: "conv",
      active: true,
      companies: [],
      removed: [],
      messages: [],
      proposals: [proposal],
    };
    const clear = { ...state, proposals: [] };
    expect(canSendConversationMessage(state, state.id)).toBe(false);
    expect(canSendConversationMessage(clear, "other")).toBe(false);
    expect(canSendConversationMessage(clear, clear.id)).toBe(true);
    expect(canAutoContinue(state, state.id, { resume: "saved" })).toBe(false);
    expect(canAutoContinue(clear, clear.id, { resume: "saved" })).toBe(true);
    expect(canAutoContinue(clear, clear.id, { message: "approve it" })).toBe(
      false,
    );
    expect(
      canAutoContinue(clear, clear.id, {
        approve: {
          company: proposal.company.origin,
          proposal: proposal.id,
          revision: proposal.revision,
        },
      }),
    ).toBe(false);
    expect(
      proposalKey({ ...state, proposals: [proposal, proposal] }),
    ).toBeUndefined();
    expect(
      proposalKey({
        ...state,
        proposals: [{ ...proposal, revision: "updated" }],
      }),
    ).not.toBe(proposalKey(state));
  });
});
