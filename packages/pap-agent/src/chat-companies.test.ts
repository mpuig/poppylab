import { afterEach, describe, expect, it, vi } from "vitest";
import { typedCommands } from "./chat-companies";
import type { HeldTurn } from "./chat-turn";
import { connected } from "./company-fixture";
import type { Command, Reading } from "./message-reading";

const bank = "https://bank.example";
const shop = "https://shop.example";
const utility = "https://power.example";

function typedTurn(
  message: string,
  command: Command,
  beside: string | null = null,
  kind: Reading["kind"] = "request",
): HeldTurn {
  return {
    conversation: {
      expires: Date.now() + 60_000,
      calls: 0,
      busy: false,
      history: [],
      connections: [
        connected(bank, "My Bank"),
        connected(utility, "Power Utility"),
      ],
    },
    catalog: [
      {
        url: shop,
        name: "Corner Shop",
        topics: [],
        area: {},
        oneAccountPerSession: false,
      },
    ],
    provider: "demo",
    modelConfig: { apiKey: undefined, model: undefined },
    message,
    written: message,
    asked: message,
    typed: undefined,
    also: [],
    reading: {
      kind,
      command,
      language: null,
      answer: null,
      besides: beside,
      mentions: [],
      follows_on: false,
      outcome: null,
      only_acknowledges: null,
      because: null,
    },
    scope: {
      stage: "request",
      parts: [],
      trace: [],
      knewLost: false,
      did: { changed: false, kept: 0 },
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

function noFetch() {
  const fetch = vi.fn(async () => {
    throw new Error("Unexpected fetch");
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

describe("typedCommands", () => {
  it("offers a Company not named in the request and holds the rest even if another is already connected", async () => {
    const fetch = noFetch();
    const rest = "show my orders";
    const turn = typedTurn(
      `Connect to my usual companies and ${rest}`,
      {
        verb: "connect",
        companies: [shop, bank],
        address: null,
      },
      rest,
    );

    const reply = await typedCommands(turn);

    expect(reply?.body).toMatchObject({
      text: expect.stringMatching(/already connected to My Bank/i),
    });
    expect(turn.conversation.asking).toEqual({
      connect: { company: shop, name: "Corner Shop", asked: rest },
    });
    expect(turn.scope.connection).toBeUndefined();
    expect(turn.conversation.connections.map((c) => c.url)).toEqual([
      bank,
      utility,
    ]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("carries the rest in command order without appending a duplicate typed address", async () => {
    const fetch = noFetch();
    const rest = "check my balance";
    const turn = typedTurn(
      `Connect to ${utility} and My Bank, then ${rest}`,
      {
        verb: "connect",
        companies: [utility, bank],
        address: utility,
      },
      rest,
    );

    expect(await typedCommands(turn)).toBeUndefined();
    expect(turn.scope.connection).toBe(turn.conversation.connections[0]);
    expect(turn.asked).toBe(rest);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not connect on a note even when the reading lists an exact name and address", async () => {
    const fetch = noFetch();
    const turn = typedTurn(
      `Remember Corner Shop is at ${shop}`,
      {
        verb: "connect",
        companies: [shop],
        address: shop,
      },
      null,
      "note",
    );

    expect(await typedCommands(turn)).toBeUndefined();
    expect(turn.scope.stage).toBe("request");
    expect(turn.conversation.asking).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("asks before removing a connected Company", async () => {
    const fetch = noFetch();
    const turn = typedTurn("Remove My Bank and Corner Shop", {
      verb: "remove",
      companies: [bank, shop],
      address: null,
    });

    expect(await typedCommands(turn)).toBeDefined();
    expect(turn.conversation.removing).toEqual({ remove: [bank] });
    expect(turn.conversation.connections.map((c) => c.url)).toEqual([
      bank,
      utility,
    ]);
    expect(fetch).not.toHaveBeenCalled();
  });
});
