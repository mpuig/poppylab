import { ChannelSession } from "@poppy-lab/pap-channel";
import { describe, expect, it, vi } from "vitest";
import type {
  AgentEvent,
  ConversationState,
  Proposal,
} from "../../shared/types.ts";
import { VoiceConversationView } from "./voice-conversation-view.ts";
import {
  canChooseAnswer,
  canDecideProposal,
  canSendConversationMessage,
} from "./voice-approval.ts";

const company: ConversationState["companies"][number] = {
  name: "Company",
  origin: "https://company.example",
  url: "https://company.example",
  signedIn: true,
  signingIn: false,
  accessLost: false,
  consentVersion: 1,
  direct: { open: false, invitation: null },
};
const proposal: Proposal = {
  id: "operation",
  company,
  revision: "r1",
  state: "declined",
  terms: {},
  expiresAt: "2030-01-01T00:00:00.000Z",
  spoken: "Review this operation",
};
const replacement = { ...proposal, revision: "r2", state: "proposed" } as const;
const state: ConversationState = {
  id: "thread",
  active: true,
  companies: [company],
  removed: [],
  proposals: [proposal],
  messages: [{ from: "agent", text: "The streamed transcript" }],
};

describe("VoiceConversationView", () => {
  it("blocks the next queued message on an unseen revision without replaying the mutation transcript", async () => {
    const scope = new ChannelSession().switchConversation(state.id);
    const voice = new VoiceConversationView(state);
    const send = vi.fn();
    const first = scope.enqueue(async () => {
      const publish = voice.beginMutation();
      await Promise.resolve();
      publish({
        ...state,
        messages: [{ from: "agent", text: "Do not replay" }],
        proposals: [replacement],
      });
    });
    const next = scope.enqueue(() => {
      if (canSendConversationMessage(voice.state, state.id)) send();
    });
    await Promise.all([first, next]);
    expect(send).not.toHaveBeenCalled();
    expect(voice.state.messages).toEqual(state.messages);
    expect(voice.authoritative.proposals).toEqual([proposal]);
    voice.receive({ type: "state", state });
    expect(voice.state.proposals).toEqual([replacement]);
    voice.receive({
      type: "proposal.updated",
      proposal: { ...replacement, state: "declined" },
    });
    expect(canSendConversationMessage(voice.state, state.id)).toBe(true);
  });

  it("keeps another company's pending revision and gates text choices across sign-out", () => {
    const other = { ...company, origin: "https://other.example" };
    const before = { ...state, companies: [company, other] };
    const voice = new VoiceConversationView(before);
    voice.beginMutation()({ ...before, proposals: [replacement] });
    expect(
      canChooseAnswer(voice.state, state.id, { message: "continue" }),
    ).toBe(false);
    voice.receive({ type: "signout", company: other });
    expect(voice.state.proposals).toEqual([replacement]);
    expect(canSendConversationMessage(voice.state, state.id)).toBe(false);
    voice.receive({
      type: "state",
      state: {
        ...before,
        companies: [company, { ...other, signedIn: false, consentVersion: 2 }],
      },
    });
    expect(voice.state.proposals).toEqual([replacement]);
  });

  it("withdraws an unseen overlay on reconnect, not on an unrelated company's sign-out", () => {
    const other = { ...company, origin: "https://other.example" };
    const before = { ...state, companies: [company, other], proposals: [] };
    const voice = new VoiceConversationView(before);
    voice.beginMutation()({ ...before, proposals: [replacement] });
    voice.receive({ type: "signout", company: other });
    expect(voice.state.proposals).toEqual([replacement]);
    voice.receive({
      type: "state",
      state: { ...before, companies: [company] },
    });
    expect(voice.state.proposals).toEqual([]);
    expect(canSendConversationMessage(voice.state, state.id)).toBe(true);
  });

  it("never offers approval for a late replacement of a withdrawn overlay", () => {
    const before = { ...state, proposals: [] };
    const voice = new VoiceConversationView(before);
    voice.beginMutation()({
      ...before,
      proposals: [{ ...proposal, state: "proposed" }],
    });
    const publish = voice.beginMutation();
    voice.receive({ type: "state", state: before });
    publish({ ...before, proposals: [replacement] });
    expect(voice.state.proposals).toEqual([]);
    expect(
      canDecideProposal(
        voice.state,
        state.id,
        {
          company: company.origin,
          proposal: replacement.id,
          revision: replacement.revision,
        },
        "approve",
      ),
    ).toBe(false);
  });

  it("removes only the old slot on a messages.replaced event", () => {
    const pending = { ...replacement, id: "another-operation" };
    const voice = new VoiceConversationView(state);
    const publish = voice.beginMutation();
    const event: AgentEvent = {
      type: "messages.replaced",
      state: { ...state, proposals: [] },
    };
    voice.receive(event);
    publish({ ...state, proposals: [proposal, pending] });
    expect(voice.state.proposals).toEqual([pending]);
    voice.receive(event);
    expect(voice.state.proposals).toEqual([pending]);
    expect(canSendConversationMessage(voice.state, state.id)).toBe(false);
  });

  it("does not roll a competing SSE revision back or revive a decision after a privacy boundary", () => {
    const voice = new VoiceConversationView(state);
    const publish = voice.beginMutation();
    const newest = { ...replacement, revision: "opaque-new" };
    voice.receive({ type: "proposal.replaced", proposal: newest });
    expect(publish({ ...state, proposals: [replacement] })?.proposals).toEqual([
      newest,
    ]);
    const stale = voice.beginMutation();
    voice.receive({ type: "signout", company });
    voice.receive({
      type: "messages.replaced",
      state: { ...state, proposals: [], messages: [] },
    });
    expect(
      stale({ ...state, proposals: [{ ...newest, state: "succeeded" }] }),
    ).toBeUndefined();
    expect(voice.state.proposals).toEqual([]);
  });
  it("keeps an exact former record informational even before SSE delivers its metadata change", () => {
    const uncertain = { ...proposal, state: "uncertain" } as const;
    const raw = { ...state, proposals: [uncertain] };
    const voice = new VoiceConversationView(raw);
    const former = { ...uncertain, informational: true, terms: {} } as const;
    expect(
      voice.beginMutation()({ ...raw, proposals: [former] })?.proposals,
    ).toEqual([former]);
    expect(voice.receive({ type: "state", state: raw })?.proposals).toEqual([
      former,
    ]);
    expect(
      voice.receive({ type: "proposal.replaced", proposal: replacement })
        ?.proposals,
    ).toEqual([replacement]);
  });
  it("redacts uncertain terms immediately on removal, including before a reconnect update", () => {
    const uncertain = {
      ...proposal,
      state: "uncertain",
      spoken: "Private",
      terms: { private: true },
    } as const;
    const voice = new VoiceConversationView({
      ...state,
      proposals: [uncertain],
    });
    const removed = voice.receive({ type: "company.removed", company });
    expect(removed?.proposals[0]).toMatchObject({
      informational: true,
      spoken: "",
      terms: {},
    });
    expect(
      voice.receive({ type: "company.added", company })?.proposals,
    ).toEqual(removed?.proposals);
  });
});
