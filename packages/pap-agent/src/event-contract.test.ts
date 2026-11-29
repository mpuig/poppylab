/**
 * The event stream's contract: a channel that starts from the stream's
 * `state` and applies every event after it (`applyEvent`) holds what
 * `getConversation` answers, at every reading, over a long conversation:
 * a Company connected, a sign-in asked for and finished, a proposal and
 * its decision, a second Company, a correction in another language, a
 * lost sign-in, a Company removed and the end.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decideProposal, getConversation, type ConversationState } from "./api";
import { applyEvent, eventsBetween, type AgentEvent } from "./api-events";
import { connected } from "./company-fixture";
import { recordOperation } from "./operation-store";
import { configureBackend, memoryBackend, seedRun } from "./runs";
import type { Connection, Run } from "./runtime";
import {
  forgetLostAccount,
  recordAsked,
  recordOwn,
  recordTurn,
  removeConnection,
  TRANSCRIPT_LIMITS,
} from "./transcript";
import type { Caller } from "./web";

const bank = "https://bank.example";
const food = "https://food.example";
const id = "run_event_contract_01";
const cookie = "e".repeat(43);
const later = () => new Date(Date.now() + 600000).toISOString();

const callerFor = (visitor: string): Caller => ({
  authentic: true,
  localDev: true,
  origin: "http://localhost:3000",
  ip: "127.0.0.1",
  user: () => visitor,
  signIns: { holds: () => false, bind: () => {}, release: () => {} },
});

/** The conversation as a reload reads it, from the run as it is now. */
async function read(run: Run): Promise<ConversationState> {
  configureBackend(memoryBackend());
  const visitor = await seedRun(cookie, id, structuredClone(run));
  const got = await getConversation(callerFor(visitor), id);
  if (!got.ok) throw new Error(got.error);
  return got.value;
}

const signIn = (connection: Connection, version: number) => {
  delete connection.auth;
  const host = new URL(connection.url).host;
  Object.assign(connection, {
    token: `access-${host}`,
    tokenType: "DPoP",
    accountToken: `refresh-${host}`,
    scopes: "accounts:read accounts:write",
    tokenExpires: Date.now() + 3600000,
    consentVersion: version,
  });
};
const propose = (
  connection: Connection,
  operation_id: string,
  summary: string,
) =>
  recordOperation(
    connection,
    {
      operation_id,
      revision: "r1",
      summary,
      terms: { amount_cents: 2500, currency: "USD" },
      expires_at: later(),
    },
    { url: `${connection.url}/api/account/transfers`, body: {} },
  );

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "development");
});
afterEach(() => {
  vi.unstubAllEnvs();
  configureBackend(memoryBackend());
});

describe("the event stream's contract", () => {
  it("rebuilds every reading of a long conversation from the first state and the events", async () => {
    const harborline = connected(bank, "Harborline Bank");
    const run: Run = {
      protocol: "1.0",
      expires: Date.now() + 3600000,
      calls: 0,
      busy: false,
      connections: [harborline],
      history: [],
    };
    let shown = await read(run);
    // What a channel holds: the stream's first event, then each one after.
    let held = applyEvent(
      {
        id,
        active: false,
        companies: [],
        removed: [],
        messages: [],
        proposals: [],
      },
      { type: "state", state: shown },
    );
    const told: Array<{ step: string; events: AgentEvent[] }> = [];
    const step = async (name: string, change: () => void) => {
      change();
      const next = await read(run);
      const events = eventsBetween(shown, next);
      for (const event of events) held = applyEvent(held, event);
      expect(held, name).toEqual(next);
      // Sent as JSON, as the stream sends them.
      expect(JSON.parse(JSON.stringify(held)), name).toEqual(next);
      told.push({ step: name, events });
      shown = next;
      return events.map((e) => e.type);
    };

    expect(
      await step("connected", () =>
        recordOwn(
          run,
          harborline,
          "connect Harborline",
          "Connected to Harborline Bank.",
        ),
      ),
    ).toEqual(["message", "message"]);

    expect(
      await step("a sign-in asked for", () =>
        recordAsked(run, harborline, [], {
          said: "my balances",
          text: "Sign in to Harborline Bank to see your balances?",
          choices: [
            {
              label: "Sign in",
              answer: { signin: { company: bank, access: "read" } },
            },
            { label: "Not now", answer: { message: "not now" } },
          ],
        }),
      ),
    ).toEqual(["message", "message"]);

    expect(
      await step("the sign-in under way", () => {
        harborline.auth = {
          state: "state-1",
          verifier: "verifier-1",
          expires: Date.now() + 300000,
          issuer: bank,
          scopes: "accounts:read",
        };
      }),
    ).toEqual(["company.updated"]);

    // The next turn takes the question's buttons away: an earlier message
    // changed, with the same author and words, and only it is sent again.
    expect(
      await step("signed in, and the turn goes on", () => {
        signIn(harborline, 1);
        recordTurn(
          run,
          harborline,
          "Sign in",
          "Your checking account holds USD 1,200.00.",
        );
      }),
    ).toEqual([
      "signin.completed",
      "company.updated",
      "messages.changed",
      "message",
      "message",
    ]);
    expect(shown.messages[3]).not.toHaveProperty("choices");
    expect(told.at(-1)!.events[2]).toEqual({
      type: "messages.changed",
      start: 3,
      deleteCount: 1,
      messages: [shown.messages[3]],
    });

    const ref = { company: bank, proposal: "op_1", revision: "r1" };
    expect(
      await step("a proposal", () => {
        propose(harborline, "op_1", "Move USD 25.00 to savings.");
        recordAsked(run, harborline, [bank], {
          said: "move 25 to savings",
          text: "Harborline Bank wants your approval to move USD 25.00 to savings.",
          choices: [
            { label: "Approve", answer: { approve: ref } },
            { label: "Decline", answer: { decline: ref } },
          ],
          proposals: [ref],
        });
      }),
    ).toEqual(["message", "message", "proposal.created"]);

    expect(
      await step("the decision", () => {
        const op = harborline.operations!.op_1!;
        op.state = "succeeded";
        op.result = { summary: "Moved USD 25.00 to savings." };
        delete op.request;
        recordAsked(run, harborline, [bank], {
          said: "Approve",
          text: "Done: Harborline Bank moved USD 25.00 to savings.",
        });
      }),
    ).toEqual(["messages.changed", "message", "message", "proposal.updated"]);

    const lantern = connected(food, "Lantern Noodle Bar");
    expect(
      await step("a second Company", () => {
        run.connections.push(lantern);
        recordOwn(
          run,
          undefined,
          "connect Lantern",
          "Connected to Lantern Noodle Bar.",
        );
      }),
    ).toEqual(["company.added", "message", "message"]);

    // Each lands among its own Company's: the bank's before Lantern's.
    expect(
      await step("a proposal at each", () => {
        signIn(lantern, 1);
        propose(lantern, "op_2", "Order two bowls of ramen.");
        propose(harborline, "op_3", "Move USD 25.00 to savings again.");
      }),
    ).toEqual([
      "signin.completed",
      "company.updated",
      "proposal.created",
      "proposal.created",
    ]);
    expect(shown.proposals.map((p) => p.id)).toEqual(["op_1", "op_3", "op_2"]);

    expect(
      await step("a result told again in other words", () => {
        harborline.operations!.op_1!.result = {
          summary: "Moved USD 25.00 to savings (ref 4471).",
        };
      }),
    ).toEqual(["proposal.updated"]);

    // A long conversation: once the transcript is at its bound, each turn
    // drops the oldest messages and sends only those it adds.
    await step("a long conversation", () => {
      for (let i = 0; i < 110; i++)
        recordTurn(run, harborline, `question ${i}`, `Answer ${i}.`);
    });
    expect(shown.messages).toHaveLength(TRANSCRIPT_LIMITS.entries);
    expect(
      await step("a turn at the bound", () =>
        recordTurn(run, harborline, "one more", "One more answer."),
      ),
    ).toEqual(["messages.changed", "message", "message"]);
    expect(told.at(-1)!.events[0]).toEqual({
      type: "messages.changed",
      start: 0,
      deleteCount: 2,
      messages: [],
    });
    expect(JSON.stringify(told.at(-1)!.events).length).toBeLessThan(1000);

    // A correction, in Spanish: the conversation goes on in it, and what
    // the agent said is read aloud in it.
    const englishSpoken = shown.proposals.map((p) => p.spoken);
    expect(
      await step("a correction in another language", () => {
        run.language = "es";
        recordTurn(
          run,
          harborline,
          "perdona, quería ver mis movimientos",
          "Estos son tus últimos movimientos.",
        );
      }),
    ).toContain("messages.changed");
    expect(
      told
        .at(-1)!
        .events.filter((e) => !e.type.startsWith("message"))
        .map((e) => e.type),
    ).toEqual(["proposal.updated", "proposal.updated", "proposal.updated"]);
    // Each proposal is read aloud in Spanish now: that is what changed.
    for (const [i, p] of shown.proposals.entries())
      expect(p.spoken).not.toBe(englishSpoken[i]);

    // What was shown with the account goes, its proposals with it.
    expect(
      await step("the bank stops taking the sign-in", () => {
        harborline.accountUnavailable = true;
        forgetLostAccount(run, harborline, false);
      }),
    ).toEqual(["access.lost", "company.updated", "messages.replaced"]);
    expect(shown.proposals.map((p) => p.id)).toEqual(["op_2"]);

    expect(
      await step("Lantern removed", () => removeConnection(run, lantern)),
    ).toEqual(["company.removed"]);

    expect(
      await step("the end", () => {
        run.expires = Date.now() - 1;
      }),
    ).toEqual(["company.updated", "conversation.ended"]);
    expect(shown).toMatchObject({
      active: false,
      keptUntil: expect.any(Number),
    });

    // Every reading was rebuilt; the whole state was sent again only where
    // no event says the change: proposals withdrawn with a lost sign-in.
    expect(
      told
        .filter((t) => t.events.some((e) => e.type === "messages.replaced"))
        .map((t) => t.step),
    ).toEqual(["the bank stops taking the sign-in"]);
  });
});

describe("a decision through the API", () => {
  it("answers with the proposal as the conversation shows it, in its language", async () => {
    // A sandbox Company: one this deployment signs in to.
    const sandbox = "https://food.papsandbox.com";
    const harborline = connected(
      sandbox,
      "Kettle Street Noodles",
      "orders:write",
    );
    propose(harborline, "op_1", "Pedido de dos boles de ramen.");
    const run: Run = {
      protocol: "1.0",
      expires: Date.now() + 3600000,
      calls: 0,
      busy: false,
      connections: [harborline],
      history: [],
      language: "es",
    };
    configureBackend(memoryBackend());
    const visitor = await seedRun(cookie, id, run);
    const decided = await decideProposal(callerFor(visitor), id, {
      proposal: "op_1",
      company: sandbox,
      revision: "r1",
      decision: "decline",
    });
    if (!decided.ok) throw new Error(decided.error);
    const { proposal, state } = decided.value;
    expect(proposal.state).toBe("declined");
    // Read aloud as the conversation's own proposals are: in Spanish.
    expect(proposal).toEqual(state.proposals[0]);
  });

  it("names the Company it was decided at, when another uses the same operation ID", async () => {
    // Operation IDs are each Company's own: two can use the same one.
    const noodles = connected(
      "https://food.papsandbox.com",
      "Kettle Street Noodles",
      "orders:write",
    );
    const grocer = connected(
      "https://flowers.papsandbox.com",
      "Northlight Flowers",
      "orders:write",
    );
    propose(noodles, "op_1", "Two bowls of ramen.");
    propose(grocer, "op_1", "Send a dozen tulips on Saturday.");
    const run: Run = {
      protocol: "1.0",
      expires: Date.now() + 3600000,
      calls: 0,
      busy: false,
      connections: [noodles, grocer],
      history: [],
    };
    configureBackend(memoryBackend());
    const visitor = await seedRun(cookie, id, run);
    const decided = await decideProposal(callerFor(visitor), id, {
      proposal: "op_1",
      // As a client may write it: the address, not just its origin.
      company: "https://flowers.papsandbox.com/",
      revision: "r1",
      decision: "decline",
    });
    if (!decided.ok) throw new Error(decided.error);
    const { proposal, state } = decided.value;
    expect(proposal.company).toEqual({
      origin: "https://flowers.papsandbox.com",
      name: "Northlight Flowers",
    });
    expect(proposal).toEqual(
      state.proposals.find(
        (p) => p.company.origin === "https://flowers.papsandbox.com",
      ),
    );
    // The other Company's proposal of the same ID still waits.
    expect(
      state.proposals.find(
        (p) => p.company.origin === "https://food.papsandbox.com",
      )?.state,
    ).toBe("proposed");
  });
});
