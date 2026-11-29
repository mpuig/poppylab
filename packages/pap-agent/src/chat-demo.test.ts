import { expect, it } from "vitest";
import type { ApiTool } from "@poppy-lab/pap-client";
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
