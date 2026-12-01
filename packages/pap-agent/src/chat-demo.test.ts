import { describe, expect, it, vi } from "vitest";
import { openApiTools, type ApiTool } from "@poppy-lab/pap-client";
import { demoReply } from "./chat-demo";
import { DEMO_EXAMPLES, demoExampleById } from "./demo-examples";
import { ProposalsFull } from "./operation-store";
import type { Connection } from "./runtime";

const example = (id: string) => {
  const found = demoExampleById(id);
  if (!found) throw new Error(`No example ${id}`);
  return found;
};
const at = (name: string, signedIn = true) =>
  ({
    url: "https://company.example",
    ...(signedIn ? { accountToken: "refresh" } : {}),
    scopes: "poppy:read poppy:write",
    company: {
      document: { organization: { name } },
      profile: { scopeHints: {} },
    },
  }) as unknown as Connection;
const tool = (value: unknown, schema: Record<string, unknown> = {}) => ({
  description: "",
  schema,
  execute: vi.fn(async () => value),
});
/**
 * The button an answer offers for this example: its words, sent back as
 * they are, with the Company whose answer offered it.
 */
const button = (id: string) => ({
  label: example(id).text,
  answer: { message: example(id).text, company: "https://company.example" },
});

it("calls the example's own tool with its own values, and offers what to try next", async () => {
  const basket = tool({ status: "approval_required", summary: "Set apples." });
  const tools = {
    my_basket: tool({ items: [] }),
    propose_basket_quantity: basket,
  } as unknown as Record<string, ApiTool>;
  const { text, raw, choices } = await demoReply(
    at("Juniper Market"),
    tools,
    example("juniper.apples-to-2"),
  );
  expect(basket.execute).toHaveBeenCalledWith({
    product_id: "apples",
    quantity: 2,
  });
  expect(raw).toEqual({ status: "approval_required", summary: "Set apples." });
  expect(text).toBe(
    "Protocol demo (no LLM). The company answered:\n\nThe company is holding this change until you approve it:\nSet apples.\n\nBasket edits and checkout are proposals only until you approve them. Demo quantities are absolute totals, not increments. For natural-language reasoning, select a model.",
  );
  // What the demo once wrote out for the User to type is a button now.
  expect(text).not.toContain("Try");
  expect(choices).toEqual(
    [
      "juniper.my-basket",
      "juniper.checkout-saturday",
      "juniper.my-orders",
      "juniper.my-deliveries",
    ].map(button),
  );
});

it("says which tool the example calls when the Company doesn't offer it", async () => {
  const { text, choices } = await demoReply(
    at("Lantern Noodle Bar"),
    {},
    example("lantern.menu"),
  );
  expect(text).toBe(
    "Protocol demo (no LLM). This example calls menu, which this Company doesn't offer here, so the demo sent nothing.",
  );
  expect(choices).toEqual([]);
});

it("asks for sign-in before it prepares a change, and reads nothing", async () => {
  const trips = tool({ trips: [] });
  const tools = {
    upcoming_trips: trips,
    add_baggage: tool({}),
  } as unknown as Record<string, ApiTool>;
  const { text } = await demoReply(
    at("Northwind Air", false),
    tools,
    example("northwind.add-bag"),
  );
  expect(text).toBe(
    "Protocol demo (no LLM). Sign in first: the demo reads your account to prepare this change, and nothing changes until you approve it.",
  );
  expect(trips.execute).not.toHaveBeenCalled();
});

it("answers the question which flight with a button for each, each with its own plan", async () => {
  const bag = tool({ status: "approval_required", summary: "Add a bag." });
  const tools = {
    upcoming_trips: tool({
      trips: [
        {
          booking_reference: "NW7K2P",
          itinerary: [
            { id: "flt_na402", flight_number: "NA 402" },
            { id: "flt_na118", flight_number: "NA 118" },
          ],
        },
      ],
    }),
    add_baggage: bag,
  } as unknown as Record<string, ApiTool>;
  const asked = await demoReply(
    at("Northwind Air"),
    tools,
    example("northwind.add-bag"),
  );
  expect(asked.text).toBe(
    "Protocol demo (no LLM). Which flight should the bag go on? Your flights are NA 402 and NA 118.",
  );
  expect(asked.choices).toEqual(
    ["northwind.bag-na402", "northwind.bag-na118"].map(button),
  );
  expect(bag.execute).not.toHaveBeenCalled();
  // The button for NA 118 runs its plan: one bag on that flight.
  const pressed = await demoReply(
    at("Northwind Air"),
    tools,
    example("northwind.bag-na118"),
  );
  expect(bag.execute).toHaveBeenCalledWith({
    booking_reference: "NW7K2P",
    flight_id: "flt_na118",
    additional_pieces: 1,
  });
  expect(pressed.text).toContain(
    "The Company holds the change until you approve it.",
  );
  expect(pressed.choices).toEqual([]);
});

it("counts a dish sold in packs as the menu lists it", async () => {
  const changed = tool(
    { status: "approval_required", summary: "Add 2 × Pork gyoza (6)." },
    { properties: { user_counted: {} } },
  );
  const tools = {
    menu: tool({ dishes: [{ id: "pork-gyoza", name: "Pork gyoza (6)" }] }),
    my_orders: tool({ orders: [{ id: "ord_1", status: "scheduled" }] }),
    delivery_slots: tool({ slots: [] }),
    change_order: changed,
  } as unknown as Record<string, ApiTool>;
  await demoReply(
    at("Lantern Noodle Bar"),
    tools,
    example("lantern.add-pork-gyoza"),
  );
  expect(changed.execute).toHaveBeenCalledWith({
    order_id: "ord_1",
    add: [{ dish_id: "pork-gyoza", quantity: 2 }],
    user_counted: "packs",
  });
});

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
  const { text } = await demoReply(
    at("Lantern Noodle Bar"),
    tools,
    example("lantern.never-arrived"),
  );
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

it("asks the Company's agent what it handles, or for a person, as the plan says", async () => {
  const send = tool({ replies: [{ data: { requests: [] } }] });
  const handoff = tool({ replies: [{ data: { handoff: "unavailable" } }] });
  const tools = {
    company_agent_send: send,
    company_agent_handoff: handoff,
  } as unknown as Record<string, ApiTool>;
  const help = await demoReply(
    at("Lantern Noodle Bar"),
    tools,
    example("lantern.customer-service"),
  );
  expect(send.execute).toHaveBeenCalledWith({ data: { request: "help" } });
  expect(handoff.execute).not.toHaveBeenCalled();
  expect(help.text).toMatch(
    /^Protocol demo \(no LLM\)\. Live Company Agent reply\./,
  );
  const person = await demoReply(
    at("Lantern Noodle Bar"),
    tools,
    example("lantern.talk-to-someone"),
  );
  expect(handoff.execute).toHaveBeenCalledWith({});
  expect(person.text).toMatch(
    /^Protocol demo \(no LLM\)\. Live Company Agent handoff\./,
  );
});

it("sends its one fixed feedback report", async () => {
  const report = tool({ sent: true });
  await demoReply(
    at("Lantern Noodle Bar"),
    { report_unsupported_task: report } as unknown as Record<string, ApiTool>,
    example("lantern.feedback"),
  );
  expect(report.execute).toHaveBeenCalledWith({
    task: "Pay with a gift card",
    description:
      "The User wanted to pay with a gift card they were given. None of the Company's APIs or its agent's requests apply a gift card.",
  });
});

it("reads through the FDX- or ESPI-shaped tools when they are there", async () => {
  const accounts = tool({ accounts: [] });
  const own = tool({ accounts: [] });
  const { text } = await demoReply(
    at("Harborline Bank"),
    {
      fdx_list_accounts: accounts,
      accounts: own,
    } as unknown as Record<string, ApiTool>,
    example("harborline.balances"),
  );
  expect(accounts.execute).toHaveBeenCalledWith({ balances: true });
  expect(own.execute).not.toHaveBeenCalled();
  expect(text).toContain("FDX-shaped tools");
  const meters = tool({ usagePoints: [] });
  const bills = tool({ bills: [] });
  await demoReply(
    at("Fernwick Power & Light"),
    {
      espi_meters: meters,
      espi_bills: tool({}),
      bills,
    } as unknown as Record<string, ApiTool>,
    example("fernwick.bills"),
  );
  expect(meters.execute).toHaveBeenCalled();
  expect(bills.execute).not.toHaveBeenCalled();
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
  // Not taken for a request the Company's description refused: the turn
  // ends with the agent's own words (`failedTurn`).
  await expect(
    demoReply(at("Juniper Market"), tools, example("juniper.move-delivery")),
  ).rejects.toBeInstanceOf(ProposalsFull);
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
    const run = () =>
      demoReply(at("Juniper Market"), tools, example("juniper.move-delivery"));
    return { sent, run };
  }

  it("sends the recurring delivery's change, as the example asks for every occurrence", async () => {
    const { sent, run } = juniper();
    const { text } = await run();
    // The agent's own field never reaches the Company.
    expect(sent).toEqual([{ day: "Saturday" }]);
    expect(text).toMatch(/^Protocol demo \(no LLM\)\. The company answered:/);
  });

  it("answers arguments the tool refuses in words, and doesn't throw", async () => {
    const { sent, run } = juniper({ note: { type: "string" } });
    const { text, choices } = await run();
    expect(sent).toEqual([]);
    expect(text).toBe(
      "Protocol demo (no LLM). The demo prepared a request for propose_delivery_change that this Company's description of the tool doesn't accept, so the demo didn't send it. To ask in your own words, select a model.",
    );
    expect(choices).toEqual([]);
  });
});

it("runs every example's plan with no word of the message: the plan is all it gets", async () => {
  // Each example's plan, with tools that answer nothing useful: none
  // throws, and none needs the message to say what to do.
  for (const each of DEMO_EXAMPLES.filter((e) => !e.with)) {
    const { text } = await demoReply(at("Company"), {}, each);
    expect(text, each.id).toMatch(/^Protocol demo \(no LLM\)\. /);
  }
});
