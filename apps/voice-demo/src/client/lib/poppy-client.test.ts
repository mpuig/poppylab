import { eventsBetween } from "@poppy-lab/pap-agent/api-events";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AgentEvent,
  AgentMessage,
  CompanyState,
  ConversationState,
  Proposal,
  SessionTokens,
} from "../../shared/types.ts";
import { applyAgentEvent, PoppyExternalClient } from "./poppy-client.ts";

const company = (name: string): CompanyState => ({
  origin: `https://${name}.example`,
  name,
  url: `https://${name}.example/`,
  signedIn: false,
  signingIn: false,
  consentVersion: 0,
  accessLost: false,
  direct: { open: false, invitation: null },
});
const alpha = company("alpha");
const beta = company("beta");
const ref = ({ origin, name }: CompanyState) => ({ origin, name });
const proposal = (
  id: string,
  owner: CompanyState,
  state: Proposal["state"],
): Proposal => ({
  id,
  company: ref(owner),
  revision: "r1",
  terms: {},
  state,
  expiresAt: "2030-01-01T00:00:00.000Z",
  spoken: id,
});
const state = (fields: Partial<ConversationState> = {}): ConversationState => ({
  id: "conversation",
  active: true,
  companies: [alpha, beta],
  removed: [],
  messages: [],
  proposals: [],
  ...fields,
});

function replay(
  initial: ConversationState,
  ...readings: ConversationState[]
): AgentEvent[] {
  const opening: AgentEvent = { type: "state", state: initial };
  let reduced = applyAgentEvent(null, opening);
  let previous = initial;
  const events: AgentEvent[] = [];
  for (const reading of readings) {
    const emitted = eventsBetween(previous, reading, { since: 0 });
    for (const event of emitted) {
      reduced = applyAgentEvent(
        reduced,
        JSON.parse(JSON.stringify(event)) as AgentEvent,
      );
    }
    expect(reduced).toEqual(reading);
    previous = reading;
    events.push(...emitted);
  }
  return events;
}

// The wire tests use the producer, not separately maintained client fixtures
// for its delta payloads, and assert the producer didn't mask a delta by reset.
describe("applyAgentEvent", () => {
  it("splices a changed question at a nonzero index, then appends identical messages", () => {
    const repeated: AgentMessage = { from: "user", text: "Yes" };
    const question: AgentMessage = { from: "agent", text: "Continue?" };
    const before = state({
      messages: [
        repeated,
        {
          ...question,
          choices: [{ label: "Yes", answer: { message: "Yes" } }],
        },
      ],
    });
    const after = state({ messages: [repeated, question, repeated, repeated] });
    expect(replay(before, after)).toEqual([
      {
        type: "messages.changed",
        start: 1,
        deleteCount: 1,
        messages: [question],
      },
      { type: "message", message: repeated },
      { type: "message", message: repeated },
    ]);
  });

  it("deletes trimmed messages even when the splice inserts nothing", () => {
    const first: AgentMessage = { from: "user", text: "hello" };
    const last: AgentMessage = { from: "agent", text: "welcome" };
    expect(
      replay(state({ messages: [first, last] }), state({ messages: [last] })),
    ).toEqual([
      { type: "messages.changed", start: 0, deleteCount: 1, messages: [] },
    ]);
  });

  it("drops removed company proposals except uncertain approvals and clears removed entries on reconnection when empty", () => {
    const lost = proposal("lost", alpha, "proposed");
    const retained = proposal("retained", alpha, "uncertain");
    const other = proposal("other", beta, "proposed");
    const before = state({ proposals: [lost, retained, other] });
    const removed = state({
      companies: [beta],
      removed: [ref(alpha)],
      proposals: [other, retained],
    });
    const reconnectedWithApproval = state({
      ...removed,
      companies: [beta, alpha],
    });
    expect(replay(before, removed, reconnectedWithApproval)).toEqual([
      { type: "company.removed", company: ref(alpha) },
      { type: "company.added", company: alpha },
    ]);

    const removedWithoutApproval = state({ ...removed, proposals: [other] });
    const reconnected = state({ companies: [beta, alpha], proposals: [other] });
    expect(
      replay(
        state({ proposals: [lost, other] }),
        removedWithoutApproval,
        reconnected,
      ),
    ).toEqual([
      { type: "company.removed", company: ref(alpha) },
      { type: "company.added", company: alpha },
    ]);
  });

  it("inserts a new proposal in company order, before another company's existing proposal", () => {
    const created = proposal("created", alpha, "proposed");
    const other = proposal("other", beta, "proposed");
    expect(
      replay(
        state({ proposals: [other] }),
        state({ proposals: [created, other] }),
      ),
    ).toEqual([{ type: "proposal.created", proposal: created }]);
  });
});

const tokens = (id: string): SessionTokens => ({
  session: id,
  accessToken: `${id}-access`,
  accessTokenExpiresAt: Date.now() + 300_000,
  refreshToken: `${id}-refresh`,
  refreshTokenExpiresAt: Date.now() + 600_000,
});

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

afterEach(() => vi.unstubAllGlobals());

describe("PoppyExternalClient.refreshTokens", () => {
  it.each([true, false])(
    "ignores an old refresh (successful: %s) without losing the replacement's single flight",
    async (succeeded) => {
      const oldResponse = deferredResponse();
      const newResponse = deferredResponse();
      const fetch = vi
        .fn()
        .mockReturnValueOnce(oldResponse.promise)
        .mockReturnValueOnce(newResponse.promise);
      vi.stubGlobal("fetch", fetch);
      const onTokens = vi.fn();
      const client = new PoppyExternalClient("https://poppy.example", onTokens);
      client.setTokens(tokens("old"));
      const oldRefresh = client.refreshTokens();
      const rejected = expect(oldRefresh).rejects.toMatchObject({
        code: "session_changed",
      });

      const replacement = tokens("new");
      client.setTokens(replacement);
      const newRefresh = client.refreshTokens();
      oldResponse.resolve(
        succeeded
          ? Response.json(tokens("stale-result"))
          : Response.json({ code: "session_revoked" }, { status: 401 }),
      );
      await rejected;
      expect(client.getTokens()).toBe(replacement);
      expect(onTokens).toHaveBeenCalledTimes(2);

      const sameFlight = client.refreshTokens();
      expect(fetch).toHaveBeenCalledTimes(2);
      const refreshed = { ...replacement, refreshToken: "rotated" };
      newResponse.resolve(Response.json(refreshed));
      await expect(newRefresh).resolves.toEqual(refreshed);
      await expect(sameFlight).resolves.toEqual(refreshed);
      expect(client.getTokens()).toEqual(refreshed);
    },
  );
});
