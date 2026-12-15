import { describe, expect, it } from "vitest";
import {
  canDecideProposal,
  ChannelSession,
  hasPendingProposal,
  ProposalReconciler,
} from "./index.ts";
import type { ChannelProposal } from "./index.ts";

const one = "https://one.example";
const two = "https://two.example";
const proposal = (
  revision: string,
  state: string,
  origin = one,
): ChannelProposal => ({
  company: { origin },
  id: "same-id",
  revision,
  state,
  expiresAt: new Date(1000).toISOString(),
});
const old = proposal("alphabetically-last", "declined");
const next = proposal("a", "proposed");
const later = proposal("2", "proposed");

describe("ProposalReconciler", () => {
  it("publishes a mutation's pending revision before admitting the next queued message", async () => {
    const scope = new ChannelSession().switchConversation("conversation");
    const channel = new ProposalReconciler<ChannelProposal>();
    channel.observe([old]);
    const sent: string[] = [];
    const send = (text: string) =>
      scope.enqueue(async () => {
        if (hasPendingProposal(true, channel.proposals, 0)) return;
        const change = channel.beginMutation();
        sent.push(text);
        const response = await Promise.resolve([next]);
        if (scope.isCurrent()) change.publish(response);
      });
    await Promise.all([send("first"), send("second")]);
    expect(sent).toEqual(["first"]);
    expect(channel.proposals).toEqual([next]);
  });

  it("blocks the next queued turn on r2 even when SSE still shows r1 declined", () => {
    const channel = new ProposalReconciler<ChannelProposal>();
    channel.observe([old]);
    const mutation = channel.beginMutation();
    expect(mutation.publish([next])).toEqual([next]);
    expect(channel.observe([{ ...old }])).toEqual([next]);
    expect(hasPendingProposal(true, channel.proposals, 0)).toBe(true);
    expect(channel.observe([next])).toEqual([next]);
    const decline = { ...next, state: "declined" };
    expect(channel.observe([decline])).toEqual([decline]);
    expect(hasPendingProposal(true, channel.proposals, 0)).toBe(false);
  });

  it("withdraws unseen overlays missing from a reconnect snapshot but keeps a gate over a known predecessor", () => {
    const channel = new ProposalReconciler<ChannelProposal>();
    const unseen = { ...next, id: "unseen" };
    channel.observe([old]);
    channel.beginMutation().publish([next, unseen]);
    expect(channel.observe([old])).toEqual([next, unseen]);
    expect(channel.observe([old], [], { snapshot: true })).toEqual([next]);
    expect(channel.observe([], [], { snapshot: true })).toEqual([]);
  });

  it.each([later, { ...next, state: "declined" }])(
    "rejects a stale $revision $state while allowing updates outside the withdrawn slot",
    (stale) => {
      const channel = new ProposalReconciler<ChannelProposal>();
      const other = proposal("other", "proposed", two);
      const created = { ...next, id: "new-id" };
      channel.observe([other]);
      channel.beginMutation().publish([next]);
      const second = channel.beginMutation();
      expect(channel.observe([other], [], { snapshot: true })).toEqual([other]);
      const decided = { ...other, state: "declined" };
      expect(second.publish([stale, decided, created])).toEqual([
        decided,
        created,
      ]);
    },
  );

  it.each([true, false])(
    "accepts a newer same-revision handback when SSE skipped the uncertain state (snapshot: %s)",
    (snapshot) => {
      const channel = new ProposalReconciler<ChannelProposal>();
      const initial = { ...next, changedAt: 10 };
      const pending = { ...next, state: "uncertain", changedAt: 20 };
      const handback = { ...next, changedAt: 30 };
      channel.observe([initial]);
      channel.beginMutation().publish([pending]);
      const late = channel.beginMutation();
      expect(channel.observe([initial], [], { snapshot })).toEqual([pending]);
      expect(channel.observe([handback], [], { snapshot })).toEqual([handback]);
      expect(late.publish([pending])).toEqual([handback]);
      expect(channel.beginMutation().publish([pending])).toEqual([handback]);
    },
  );

  it("does not let a late response overwrite newer SSE, but ignores unrelated SSE changes", () => {
    const channel = new ProposalReconciler<ChannelProposal>();
    const other = proposal("r1", "proposed", two);
    channel.observe([old, other]);
    const mutation = channel.beginMutation();
    const otherNew = { ...other, state: "declined" };
    channel.observe([later, otherNew]);
    expect(mutation.publish([next, other])).toEqual([later, otherNew]);
    const second = channel.beginMutation();
    channel.observe([later, { ...otherNew, state: "refused" }]);
    const settled = { ...later, state: "declined" };
    expect(second.publish([settled])).toEqual([
      settled,
      { ...otherNew, state: "refused" },
    ]);
    expect(channel.observe([later, otherNew])).toEqual([settled, otherNew]);
  });

  it("allows a new revision when an earlier same-revision decline arrives in flight", () => {
    const channel = new ProposalReconciler<ChannelProposal>();
    channel.observe([{ ...old, state: "proposed" }]);
    const mutation = channel.beginMutation();
    channel.observe([old]);
    expect(mutation.publish([next])).toEqual([next]);
  });

  it("accepts a decision when the stream catches up to the exact effective baseline in flight", () => {
    const channel = new ProposalReconciler<ChannelProposal>();
    channel.observe([old]);
    channel.beginMutation().publish([next]);
    const mutation = channel.beginMutation();
    channel.observe([next]);
    const declined = { ...next, state: "declined" };
    expect(mutation.publish([declined])).toEqual([declined]);
  });

  it("does not let a later mutation snapshot resurrect a known predecessor", () => {
    const channel = new ProposalReconciler<ChannelProposal>();
    channel.observe([{ ...old, state: "proposed" }]);
    channel.beginMutation().publish([next]);
    expect(channel.beginMutation().publish([old])).toEqual([next]);
  });

  it("keeps blocking on the SSE-confirmed revision when a later mutation returns its predecessor", () => {
    const channel = new ProposalReconciler<ChannelProposal>();
    const other = proposal(old.revision, old.state, two);
    const pendingOther = { ...other, state: "proposed" };
    channel.observe([old, pendingOther]);
    channel.beginMutation().publish([next]);
    channel.observe([next, pendingOther]);
    expect(channel.beginMutation().publish([old, other])).toEqual([
      next,
      other,
    ]);
    expect(hasPendingProposal(true, channel.proposals, 0)).toBe(true);
    expect(channel.beginMutation().publish([later, other])).toEqual([
      later,
      other,
    ]);
    expect(channel.observe([later])).toEqual([later]);
    expect(channel.beginMutation().publish([old])).toEqual([later]);
    expect(channel.observe([old])).toEqual([old]); // Ordered SSE is authoritative.
  });

  it("remembers an acknowledged revision even if SSE already advanced its decision, until the slot is removed", () => {
    const channel = new ProposalReconciler<ChannelProposal>();
    channel.observe([old]);
    channel.beginMutation().publish([next]);
    const declined = { ...next, state: "declined" };
    expect(channel.observe([declined])).toEqual([declined]);
    expect(channel.beginMutation().publish([old])).toEqual([declined]);
    channel.observe([], [one]);
    channel.observe([]);
    expect(channel.beginMutation().publish([old])).toEqual([old]);
  });

  it("does not accept proposals from a mutation after removal, even if the stream never saw them", () => {
    const channel = new ProposalReconciler<ChannelProposal>();
    const mutation = channel.beginMutation();
    channel.observe([], [one]);
    expect(mutation.publish([next])).toEqual([]);
  });

  it("holds a successive local revision through SSE catch-up and allows removal to win", () => {
    const channel = new ProposalReconciler<ChannelProposal>();
    channel.observe([old]);
    channel.beginMutation().publish([next]);
    channel.beginMutation().publish([later]);
    expect(channel.observe([next])).toEqual([later]);
    expect(channel.observe([])).toEqual([]);
  });

  it.each([true, false])(
    "does not resurrect a slot created and withdrawn during a mutation (snapshot: %s)",
    (snapshot) => {
      const channel = new ProposalReconciler<ChannelProposal>();
      const created = { ...next, id: "mutation-only" };
      channel.observe([]);
      const mutation = channel.beginMutation();
      channel.observe([old]);
      channel.observe([], [], { snapshot });
      channel.observe([], [], { snapshot: true });
      expect(mutation.publish([next, created])).toEqual([created]);
      // A later mutation starts a new observation window.
      expect(channel.beginMutation().publish([next])).toEqual([created, next]);
    },
  );

  it("does not republish unchanged baseline entries, resurrect removals, or apply a mutation twice", () => {
    const channel = new ProposalReconciler<ChannelProposal>();
    channel.observe([old]);
    const unchanged = channel.beginMutation();
    channel.observe([]);
    expect(unchanged.publish([old])).toEqual([]);
    expect(unchanged.publish([next])).toEqual([]);
    channel.observe([old]);
    const changed = channel.beginMutation();
    channel.observe([]);
    expect(changed.publish([next])).toEqual([]);
  });
});

describe("canDecideProposal", () => {
  it("requires a current exact ref, active conversation, and matching authority", () => {
    const state = { id: "conv", active: true };
    const ref = { company: one, proposal: next.id, revision: next.revision };
    expect(
      canDecideProposal(state, "conv", [next], ref, "active", "approve", 0),
    ).toBe(true);
    expect(
      canDecideProposal(state, "conv", [next], ref, "active", "wait", 1000),
    ).toBe(false);
    expect(
      canDecideProposal(state, "another", [next], ref, "active", "approve", 0),
    ).toBe(false);
    expect(
      canDecideProposal(
        state,
        "conv",
        [next],
        { ...ref, company: two },
        "active",
        "decline",
        0,
      ),
    ).toBe(false);
    expect(
      canDecideProposal(
        state,
        "conv",
        [next],
        { ...ref, revision: old.revision },
        "active",
        "decline",
        0,
      ),
    ).toBe(false);
    const uncertain = { ...next, state: "uncertain" };
    for (const action of ["retry", "settle"] as const) {
      expect(
        canDecideProposal(
          state,
          "conv",
          [uncertain],
          ref,
          "active",
          action,
          1000,
        ),
      ).toBe(true);
      expect(
        canDecideProposal(
          state,
          "conv",
          [uncertain],
          ref,
          "removed",
          action,
          0,
        ),
      ).toBe(false);
      expect(
        canDecideProposal(
          state,
          "conv",
          [uncertain],
          ref,
          "unknown",
          action,
          0,
        ),
      ).toBe(false);
      expect(
        canDecideProposal(
          { ...state, active: false },
          "conv",
          [uncertain],
          ref,
          "active",
          action,
          0,
        ),
      ).toBe(false);
    }
  });
});
