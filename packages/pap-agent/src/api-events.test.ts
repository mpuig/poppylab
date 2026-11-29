import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentMessage, ConversationState, Proposal } from "./api";
import {
  applyEvent,
  eventsBetween,
  holdStream,
  MAX_STREAMS,
  MAX_VISITOR_STREAMS,
  STREAM_MS,
} from "./api-events";
import { match, ROUTES } from "./api-http";
import { configureBackend, memoryBackend, type Backend } from "./runs";

const bank = { origin: "https://bank.example", name: "Harborline Bank" };
const company = (signedIn = false, consentVersion = 0) => ({
  ...bank,
  url: `${bank.origin}/`,
  signedIn,
  signingIn: false,
  consentVersion,
  accessLost: false,
  direct: { open: false, invitation: null },
});
const proposal = (change: Partial<Proposal> = {}): Proposal => ({
  id: "op_1",
  company: bank,
  revision: "r1",
  terms: { amount_cents: 2500 },
  state: "proposed",
  expiresAt: new Date(10_000).toISOString(),
  spoken: "Harborline Bank wants your approval for a change.",
  ...change,
});
const state = (change: Partial<ConversationState> = {}): ConversationState => ({
  id: "run_events_000001",
  active: true,
  companies: [company()],
  removed: [],
  messages: [{ from: "user", text: "my account balances" }],
  proposals: [],
  ...change,
});

/** The events between two readings, held to rebuilding the second. */
function between(
  before: ConversationState,
  after: ConversationState,
  times?: { since?: number; now?: number },
) {
  const events = eventsBetween(before, after, times);
  expect(events.reduce(applyEvent, before)).toEqual(after);
  return events;
}

describe("what changed between two readings of a conversation", () => {
  it("says a sign-in finished, once, and a sign-in again after it, with the Company as it stands", () => {
    expect(between(state(), state({ companies: [company(true, 1)] }))).toEqual([
      { type: "signin.completed", company: bank },
      { type: "company.updated", company: company(true, 1) },
    ]);
    expect(
      between(
        state({ companies: [company(true, 1)] }),
        state({ companies: [company(true, 2)] }),
      ),
    ).toEqual([
      { type: "signin.completed", company: bank },
      { type: "company.updated", company: company(true, 2) },
    ]);
    expect(
      between(
        state({ companies: [company(true, 1)] }),
        state({ companies: [company(true, 1)] }),
      ),
    ).toEqual([]);
  });

  it("says a sign-in under way ended without signing in, and only how the Company stands while it waits", () => {
    const waiting = { ...company(), signingIn: true };
    expect(between(state(), state({ companies: [waiting] }))).toEqual([
      { type: "company.updated", company: waiting },
    ]);
    expect(between(state({ companies: [waiting] }), state())).toEqual([
      { type: "signin.failed", company: bank },
      { type: "company.updated", company: company() },
    ]);
    // Asking for more access, signed in: the sign-in that had been there stays.
    const more = { ...company(true, 1), signingIn: true };
    expect(
      between(
        state({ companies: [more] }),
        state({ companies: [company(true, 1)] }),
      ),
    ).toEqual([
      { type: "signin.failed", company: bank },
      { type: "company.updated", company: company(true, 1) },
    ]);
    expect(
      between(
        state({ companies: [more] }),
        state({ companies: [company(true, 2)] }),
      ),
    ).toEqual([
      { type: "signin.completed", company: bank },
      { type: "company.updated", company: company(true, 2) },
    ]);
  });

  it("gives what was said since, and what changed before it in place", () => {
    const said = {
      from: "company" as const,
      text: "Yes, I can.",
      company: bank,
      direct: true,
    };
    expect(
      between(state(), state({ messages: [...state().messages, said] })),
    ).toEqual([{ type: "message", message: said }]);
    expect(between(state(), state({ messages: [said] }))).toEqual([
      { type: "messages.changed", start: 0, deleteCount: 1, messages: [said] },
    ]);
  });

  it("splices an earlier message that changed, though its author and words didn't", () => {
    const asked = {
      from: "agent" as const,
      text: "Sign in to Harborline Bank?",
      spoken: "Sign in to Harborline Bank?",
      choices: [
        {
          label: "Sign in",
          answer: { signin: { company: bank.origin, access: "read" as const } },
        },
      ],
    };
    const answered = { from: "user" as const, text: "Sign in" };
    const first = { from: "user" as const, text: "my balances" };
    const before = state({ messages: [first, asked] });
    // The next turn took its buttons away: that message, then the new one.
    const without: AgentMessage = { ...asked };
    delete without.choices;
    expect(
      between(before, state({ messages: [first, without, answered] })),
    ).toEqual([
      {
        type: "messages.changed",
        start: 1,
        deleteCount: 1,
        messages: [without],
      },
      { type: "message", message: answered },
    ]);
    // Read aloud in another language.
    const spanish = { ...asked, spoken: "¿Iniciar sesión en Harborline Bank?" };
    expect(between(before, state({ messages: [first, spanish] }))).toEqual([
      {
        type: "messages.changed",
        start: 1,
        deleteCount: 1,
        messages: [spanish],
      },
    ]);
    // The same message read again, its members in another order, is no change.
    const reordered = state({
      messages: [
        first,
        Object.fromEntries(Object.entries(asked).reverse()) as never,
      ],
    });
    expect(between(before, reordered)).toEqual([]);
  });

  it("drops the oldest messages as a long transcript is kept to its bound, and sends only what is new", () => {
    const line = (i: number) => ({ from: "user" as const, text: `line ${i}` });
    const lines = Array.from({ length: 200 }, (_, i) => line(i));
    const before = state({ messages: lines });
    const after = state({
      messages: [...lines.slice(2), line(200), line(201)],
    });
    const events = between(before, after);
    expect(events).toEqual([
      { type: "messages.changed", start: 0, deleteCount: 2, messages: [] },
      { type: "message", message: line(200) },
      { type: "message", message: line(201) },
    ]);
    expect(JSON.stringify(events).length).toBeLessThan(400);
  });

  it("splices what was taken back between what stays", () => {
    const line = (i: number) => ({ from: "agent" as const, text: `line ${i}` });
    const before = state({ messages: [line(0), line(1), line(2), line(3)] });
    expect(
      between(before, state({ messages: [line(0), line(9), line(3)] })),
    ).toEqual([
      {
        type: "messages.changed",
        start: 1,
        deleteCount: 2,
        messages: [line(9)],
      },
    ]);
    expect(between(before, state({ messages: [] }))).toEqual([
      { type: "messages.changed", start: 0, deleteCount: 4, messages: [] },
    ]);
  });

  it("says a proposal came, ran out on its time, or came back with new terms", () => {
    const waiting = state({ proposals: [proposal()] });
    expect(between(state(), waiting)).toEqual([
      { type: "proposal.created", proposal: proposal() },
    ]);
    // Nothing is written when its time passes: the readings' times tell.
    expect(between(waiting, waiting, { since: 9_000, now: 11_000 })).toEqual([
      { type: "proposal.expired", proposal: proposal() },
    ]);
    expect(between(waiting, waiting, { since: 11_000, now: 12_000 })).toEqual(
      [],
    );
    const renewed = state({ proposals: [proposal({ revision: "r2" })] });
    expect(between(waiting, renewed, { since: 0, now: 1 })).toEqual([
      { type: "proposal.replaced", proposal: proposal({ revision: "r2" }) },
    ]);
    const done = state({ proposals: [proposal({ state: "succeeded" })] });
    expect(between(waiting, done, { since: 0, now: 1 })).toEqual([
      { type: "proposal.updated", proposal: proposal({ state: "succeeded" }) },
    ]);
    // Anything else it shows that changed: its result, how it is read aloud.
    const told = state({
      proposals: [proposal({ state: "succeeded", result: "Moved." })],
    });
    expect(between(done, told, { since: 0, now: 1 })).toEqual([
      {
        type: "proposal.updated",
        proposal: proposal({ state: "succeeded", result: "Moved." }),
      },
    ]);
  });

  it("tells the User's word on an unknown outcome from terms that ran out", () => {
    const unknown = state({ proposals: [proposal({ state: "uncertain" })] });
    // "It wasn't done": the User's word, not an expiry.
    const notDone = proposal({
      state: "expired",
      result: "You checked and said this wasn't done.",
      userSaid: { outcome: "not_done", at: 5_000 },
    });
    expect(
      between(unknown, state({ proposals: [notDone] }), { since: 0, now: 1 }),
    ).toEqual([{ type: "proposal.updated", proposal: notDone }]);
    // "It was done": who approved it, and the User's word.
    const done = proposal({
      state: "succeeded",
      approvedBy: { approver: "user", reference: "apr_1" },
      userSaid: { outcome: "done", at: 5_000 },
    });
    expect(
      between(unknown, state({ proposals: [done] }), { since: 0, now: 1 }),
    ).toEqual([{ type: "proposal.updated", proposal: done }]);
    // Terms that ran out are still an expiry.
    const lapsed = proposal({ state: "expired" });
    expect(
      between(
        state({ proposals: [proposal()] }),
        state({ proposals: [lapsed] }),
        {
          since: 0,
          now: 1,
        },
      ),
    ).toEqual([{ type: "proposal.expired", proposal: lapsed }]);
  });

  it("gives the whole state when a proposal was withdrawn, which no event says", () => {
    const waiting = state({ proposals: [proposal()] });
    expect(between(waiting, state(), { since: 0, now: 1 })).toEqual([
      { type: "messages.replaced", state: state() },
    ]);
  });

  it("says a Company came or went, and that the conversation ended", () => {
    expect(between(state({ companies: [] }), state())).toEqual([
      { type: "company.added", company: company() },
    ]);
    expect(between(state(), state({ companies: [], removed: [bank] }))).toEqual(
      [{ type: "company.removed", company: bank }],
    );
    expect(between(state(), state({ active: false, keptUntil: 5 }))).toEqual([
      { type: "conversation.ended", keptUntil: 5 },
    ]);
  });
});

it("routes each path of /api/v1 to one operation, with its names", () => {
  const id = "a".repeat(43);
  expect(match("POST", "/api/v1/conversations")).toEqual({
    operation: "startConversation",
    names: {},
  });
  expect(
    match("POST", `/api/v1/conversations/${id}/proposals/_proposal/decision`),
  ).toEqual({
    operation: "decideProposal",
    names: { id, proposal: "_proposal" },
  });
  expect(match("GET", `/api/v1/conversations/${id}/messages`)).toBeUndefined();
  expect(match("GET", "/api/v1/conversations/a%2Fb")).toBeUndefined();
  const opaque = "p".repeat(22);
  expect(match("DELETE", `/api/v1/account/passkeys/${opaque}`)).toEqual({
    operation: "removePasskey",
    names: { passkey: opaque },
  });
  expect(
    match("DELETE", `/api/v1/account/sessions/${opaque.slice(1)}`),
  ).toBeUndefined();
  expect(new Set(ROUTES.map((r) => r.operation)).size).toBe(ROUTES.length);
});

describe("holdStream concurrency cap", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("caps a custom bucket to its limit, releases on close, and writes a short expires", async () => {
    vi.useFakeTimers({ now: 1_000_000, toFake: ["Date"] });
    const base = memoryBackend();
    const expiries: Array<number | undefined> = [];
    const backend: Backend = {
      ...base,
      put(bucket, key, value, expected, expires) {
        expiries.push(expires);
        return base.put(bucket, key, value, expected, expires);
      },
    };
    const held: Array<NonNullable<Awaited<ReturnType<typeof holdStream>>>> = [];
    for (let i = 0; i < MAX_VISITOR_STREAMS; i++) {
      const slot = await holdStream({
        bucket: "visitor_hash_1",
        backend,
        limit: MAX_VISITOR_STREAMS,
      });
      expect(slot).toBeDefined();
      held.push(slot!);
    }
    expect(
      await holdStream({
        bucket: "visitor_hash_1",
        backend,
        limit: MAX_VISITOR_STREAMS,
      }),
    ).toBeUndefined();
    // Every write sets a short expires (at most STREAM_MS + 60s) so DO alarms stay bounded.
    expect(expiries).toHaveLength(MAX_VISITOR_STREAMS);
    for (const exp of expiries) {
      expect(exp).toBeDefined();
      expect(exp!).toBeLessThanOrEqual(1_000_000 + STREAM_MS + 60_000);
    }
    // Releasing one slot allows a new stream to be held.
    await held[0]!.release();
    const replacement = await holdStream({
      bucket: "visitor_hash_1",
      backend,
      limit: MAX_VISITOR_STREAMS,
    });
    expect(replacement).toBeDefined();
    // Abandoned slots expire after STREAM_MS + 60s even without release().
    vi.setSystemTime(1_000_000 + STREAM_MS + 60_001);
    const afterExpiry = await holdStream({
      bucket: "visitor_hash_1",
      backend,
      limit: MAX_VISITOR_STREAMS,
    });
    expect(afterExpiry).toBeDefined();
  });

  it("keeps signed-in accounts capped at MAX_STREAMS (10)", async () => {
    configureBackend(memoryBackend());
    const held: Array<NonNullable<Awaited<ReturnType<typeof holdStream>>>> = [];
    for (let i = 0; i < MAX_STREAMS; i++) {
      const slot = await holdStream("acct_test_1");
      expect(slot).toBeDefined();
      held.push(slot!);
    }
    expect(await holdStream("acct_test_1")).toBeUndefined();
    await held[0]!.release();
    expect(await holdStream("acct_test_1")).toBeDefined();
  });
});
