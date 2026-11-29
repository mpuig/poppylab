import { describe, expect, it } from "vitest";
import { openApiTools, type ApiTool } from "@poppy-lab/pap-client";
import { demoReply } from "./chat-demo";
import type { HeldTurn } from "./chat-turn";
import { ProposalsFull } from "./operation-store";
import type { Connection } from "./runtime";

it("says where the Company's invitation to talk is answered", async () => {
  const sent: unknown[] = [];
  const tools = {
    company_agent_send: {
      execute: async (args: { data: { request: string } }) => {
        sent.push(args.data);
        return args.data.request === "order_status"
          ? { replies: [{ data: { last_delivery: { id: "ord_LNB0907" } } }] }
          : {
              replies: [
                { text: "Refunding all of order ord_LNB0907 needs a word." },
              ],
            };
      },
    },
  } as unknown as Record<string, ApiTool>;
  const connection = {
    url: "https://food-demo.poppylab.dev",
    company: { document: { organization: { name: "Lantern Noodle Bar" } } },
  } as unknown as Connection;
  const turn = {
    asked: "My last order never arrived.",
    conversation: { history: [], connections: [connection] },
  } as unknown as HeldTurn;
  const { text } = await demoReply(turn, connection, tools);
  expect(sent).toEqual([
    { request: "order_status" },
    { request: "order_not_delivered", order_id: "ord_LNB0907" },
  ]);
  // The invitation is a question in the conversation, where it arrived,
  // with its own buttons: no panel sits above the message box any more.
  expect(text).not.toMatch(/above the message box/);
  expect(text).toMatch(
    /If the Company asks to talk with you, Iris asks you in the conversation, and you can answer in words\.$/,
  );
});

it("lets a proposal with no place to keep it end the demo's turn (Operations v3 §7)", async () => {
  const tools = {
    propose_delivery_change: {
      description: "Move the recurring delivery.",
      schema: {
        type: "object",
        properties: { day: { type: "string" } },
        additionalProperties: false,
      },
      execute: async () => {
        throw new ProposalsFull();
      },
    },
  } as unknown as Record<string, ApiTool>;
  const connection = {
    url: "https://grocery-demo.poppylab.dev",
    accountToken: "refresh",
    scopes: "poppy:read poppy:write",
    company: { document: { organization: { name: "Juniper Market" } } },
  } as unknown as Connection;
  const turn = {
    asked: "Move my delivery to Saturday",
    conversation: { history: [], connections: [connection] },
  } as unknown as HeldTurn;
  // Not taken for a request the Company's description refused: the turn
  // ends with the agent's own words (`failedTurn`).
  await expect(demoReply(turn, connection, tools)).rejects.toBeInstanceOf(
    ProposalsFull,
  );
});

describe("a change to every occurrence (x-poppy-change-scope)", () => {
  /**
   * Juniper's delivery-day change as its spec declares it, through the real
   * OpenAPI adapter; `extra` adds a required field the demo can't fill.
   */
  function juniper(extra?: Record<string, unknown>) {
    const sent: unknown[] = [];
    const properties = {
      day: { type: "string", enum: ["Tuesday", "Thursday", "Saturday"] },
      ...extra,
    };
    const tools = openApiTools(
      {
        paths: {
          "/api/account/delivery-change": {
            post: {
              operationId: "propose_delivery_change",
              "x-poppy-proposal": true,
              "x-poppy-change-scope": "recurring",
              "x-poppy-scopes": ["poppy:read", "poppy:write"],
              requestBody: {
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      properties,
                      required: Object.keys(properties),
                      additionalProperties: false,
                    },
                  },
                },
              },
              responses: { "403": { description: "approval_required" } },
            },
          },
        },
      },
      "https://grocery-demo.poppylab.dev/poppy/openapi.json",
      {
        allowProposals: true,
        blockedPaths: [],
        trace: () => {},
        request: async (_url, _method, body) => {
          sent.push(body);
          return { status: "approval_required" };
        },
      },
    );
    const connection = {
      url: "https://grocery-demo.poppylab.dev",
      accountToken: "refresh",
      scopes: "poppy:read poppy:write",
      company: {
        document: { organization: { name: "Juniper Market" } },
        profile: { scopeHints: {} },
      },
    } as unknown as Connection;
    const say = (asked: string) =>
      demoReply(
        {
          asked,
          conversation: { history: [], connections: [connection] },
        } as unknown as HeldTurn,
        connection,
        tools,
      );
    return { sent, say };
  }

  it("sends the recurring delivery's change, as the User asked for every occurrence", async () => {
    const { sent, say } = juniper();
    const { text } = await say("Move my recurring delivery to Saturday.");
    // The agent's own field never reaches the Company.
    expect(sent).toEqual([{ day: "Saturday" }]);
    expect(text).toMatch(/^Protocol demo \(no LLM\)\. The company answered:/);
  });

  it("sends nothing for one date or one week, and says so in plain words", async () => {
    for (const asked of [
      "Move just this week's delivery to Saturday.",
      "Move next week’s delivery to Saturday",
      "Move my delivery on 18 May to Saturday",
    ]) {
      const { sent, say } = juniper();
      const { text, raw } = await say(asked);
      expect(sent).toEqual([]);
      expect(raw).toBeUndefined();
      expect(text).toBe(
        "Protocol demo (no LLM). Juniper Market only offers this change for every delivery from now on, and you asked about one. Nothing was sent or proposed. To change every delivery, ask for your recurring delivery.",
      );
    }
  });

  it("answers arguments the tool refuses in words, and doesn't throw", async () => {
    const { sent, say } = juniper({ note: { type: "string" } });
    const { text } = await say("Move my recurring delivery to Saturday.");
    expect(sent).toEqual([]);
    expect(text).toBe(
      "Protocol demo (no LLM). The demo prepared a request for propose_delivery_change that this Company's description of the tool doesn't accept, so the demo didn't send it. Ask for it in other words or with other values, or select a model.",
    );
  });
});
