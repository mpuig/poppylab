import { expect, it, vi } from "vitest";
import {
  demoChange,
  demoChangeKind,
  demoChangeReply,
  demoChangeReplyNow,
  type DemoTools,
} from "./demo-changes";
import { DEMO_EXAMPLES, demoExampleById } from "./demo-examples";
import { readable } from "./demo-text";

const tool = (value: unknown) => ({ execute: vi.fn(async () => value) });
const key = () => "key_fixture_0001";
/** The plan of the example with this ID. */
const plan = (id: string) => {
  const example = demoExampleById(id);
  if (!example) throw new Error(`No example ${id}`);
  return example.plan;
};
const change = (id: string, tools: DemoTools) =>
  demoChange(plan(id), tools, key);

const restaurant = (): DemoTools => ({
  menu: tool({
    dishes: [
      { id: "shoyu-ramen", name: "Shoyu ramen" },
      { id: "pork-gyoza", name: "Pork gyoza (6)" },
      { id: "edamame", name: "Salted edamame" },
      { id: "matcha-ice", name: "Matcha ice cream" },
    ],
  }),
  delivery_slots: tool({
    slots: [
      { id: "fri-1830", label: "Friday 18:30–19:00" },
      { id: "sun-1300", label: "Sunday 13:00–13:30" },
      { id: "sun-1900", label: "Sunday 19:00–19:30" },
    ],
  }),
  my_orders: tool({
    orders: [
      {
        id: "ord_LNB1001",
        status: "scheduled",
        slot: { id: "fri-1830" },
        items: [
          { dish_id: "shoyu-ramen", name: "Shoyu ramen", quantity: 2 },
          { dish_id: "edamame", name: "Salted edamame", quantity: 1 },
        ],
      },
    ],
  }),
  change_order: tool({}),
});
const bank = (): DemoTools => ({
  accounts: tool({
    accounts: [
      {
        id: "acc_A100",
        name: "Operating checking",
        type: "checking",
        status: "active",
      },
      {
        id: "acc_A200",
        name: "Reserve savings",
        type: "savings",
        status: "active",
      },
    ],
  }),
  recipients: tool({
    recipients: [
      { id: "rcp_1", name: "Beacon Studio LLC", status: "active" },
      { id: "rcp_2", name: "Old Wharf Storage", status: "inactive" },
      { id: "rcp_3", name: "Fernwick Power & Light", status: "active" },
    ],
  }),
  transfer_between_accounts: tool({}),
  request_payment: tool({}),
});
const airline = (
  itinerary = [
    { id: "flt_na402", flight_number: "NA 402" },
    { id: "flt_na118", flight_number: "NA 118" },
  ],
): DemoTools => ({
  upcoming_trips: tool({
    trips: [
      {
        booking_reference: "NW7K2P",
        itinerary,
        upgrade_offer: { id: "upg_1", flight_id: itinerary.at(-1)!.id },
      },
    ],
  }),
  accept_upgrade: tool({}),
  add_baggage: tool({}),
});

it("has a plan for every example, and buttons only for examples it has", () => {
  const ids = new Set(DEMO_EXAMPLES.map((e) => e.id));
  expect(ids.size).toBe(DEMO_EXAMPLES.length);
  for (const example of DEMO_EXAMPLES) {
    expect(example.id.startsWith(`${example.company}.`), example.id).toBe(true);
    for (const next of example.plan.next ?? [])
      expect(demoExampleById(next)?.company, `${example.id} → ${next}`).toBe(
        example.company,
      );
  }
});

it("changes the scheduled order as its plan says, from what it read", async () => {
  const tools = restaurant();
  expect(await change("lantern.matcha-and-sunday", tools)).toEqual({
    call: "change_order",
    args: {
      order_id: "ord_LNB1001",
      slot_id: "sun-1300",
      add: [{ dish_id: "matcha-ice", quantity: 1 }],
    },
    because:
      "The demo read your scheduled order ord_LNB1001, the menu and the delivery slots, and asked for: add 1 × Matcha ice cream; move to Sunday 13:00–13:30.",
  });
  expect(await change("lantern.add-pork-gyoza", restaurant())).toMatchObject({
    args: { add: [{ dish_id: "pork-gyoza", quantity: 2 }] },
  });
  // The day's first slot is its lunch slot.
  expect(await change("lantern.move-to-sunday", restaurant())).toMatchObject({
    args: { order_id: "ord_LNB1001", slot_id: "sun-1300" },
  });
});

it("says what the order doesn't allow, and offers the slots to read", async () => {
  // A dish comes off only an order that has it.
  expect(await change("lantern.remove-pork-gyoza", restaurant())).toEqual({
    say: "Pork gyoza (6) isn't in your order. Your order has 2 × Shoyu ramen and 1 × Salted edamame.",
  });
  const moved = restaurant();
  moved.my_orders = tool({
    orders: [{ id: "ord_1", status: "scheduled", slot: { id: "sun-1300" } }],
  });
  expect(await change("lantern.move-to-sunday", moved)).toEqual({
    say: "Your order is already scheduled for Sunday 13:00–13:30, so there is nothing to move.",
  });
  // Already there, with a dish to add: only the dish is asked for.
  expect(await change("lantern.matcha-and-sunday", moved)).toMatchObject({
    args: { order_id: "ord_1", add: [{ dish_id: "matcha-ice", quantity: 1 }] },
  });
  const noSunday = restaurant();
  noSunday.delivery_slots = tool({
    slots: [{ id: "fri-1830", label: "Friday 18:30–19:00" }],
  });
  expect(await change("lantern.move-to-sunday", noSunday)).toEqual({
    say: "There is no delivery slot on Sunday.",
    next: ["lantern.slots"],
  });
  const noOrder = restaurant();
  noOrder.my_orders = tool({ orders: [] });
  expect(await change("lantern.add-matcha", noOrder)).toEqual({
    say: "There is no scheduled order to change.",
  });
  expect(noOrder.change_order!.execute).not.toHaveBeenCalled();
});

it("transfers and pays as the plan says, from the accounts it read", async () => {
  expect(await change("harborline.transfer-500", bank())).toEqual({
    call: "transfer_between_accounts",
    args: {
      source_account_id: "acc_A100",
      destination_account_id: "acc_A200",
      amount_cents: 50000,
      idempotency_key: "key_fixture_0001",
    },
    because:
      "The demo read your accounts and asked to transfer $500.00 from Operating checking to Reserve savings.",
  });
  expect(await change("harborline.beacon-125", bank())).toEqual({
    call: "request_payment",
    args: {
      source_account_id: "acc_A100",
      recipient_id: "rcp_1",
      amount_cents: 12500,
      memo: "the quarterly report",
      idempotency_key: "key_fixture_0001",
    },
    because:
      "The demo read your accounts and saved recipients, and asked to pay Beacon Studio LLC $125.00 from Operating checking.",
  });
  expect(await change("harborline.beacon-900", bank())).toMatchObject({
    args: { recipient_id: "rcp_1", memo: "Payment asked for in the demo" },
  });
});

it("asks who to pay, with a button for each active recipient it has an example for", async () => {
  const tools = bank();
  expect(await change("harborline.old-landlord", tools)).toEqual({
    say: "Who should be paid? Your active saved recipients are Beacon Studio LLC and Fernwick Power & Light.",
    next: ["harborline.beacon-900"],
  });
  expect(tools.request_payment!.execute).not.toHaveBeenCalled();
  // Robin has no Beacon Studio: no button, only the question.
  const robin = bank();
  robin.recipients = tool({
    recipients: [{ id: "rcp_9", name: "Morrow Workshop", status: "active" }],
  });
  expect(await change("harborline.old-landlord", robin)).toEqual({
    say: "Who should be paid? Your active saved recipients are Morrow Workshop.",
    next: [],
  });
});

it("keeps a transfer within what the bank takes, and offers ones that are", async () => {
  const tools = bank();
  tools.transfer_between_accounts!.schema = {
    properties: { amount_cents: { type: "integer", maximum: 250000 } },
  };
  expect(await change("harborline.transfer-3000", tools)).toEqual({
    say: "$3000.00 is more than this bank takes in one request: $2500.00 at most. The demo didn't ask the bank for it.",
    next: ["harborline.transfer-500", "harborline.transfer-1000"],
  });
  tools.transfer_between_accounts!.schema = {
    properties: { amount_cents: { type: "integer", maximum: 60000 } },
  };
  expect(await change("harborline.transfer-3000", tools)).toMatchObject({
    next: ["harborline.transfer-500"],
  });
  // Nothing was read to say so, and nothing was asked for.
  expect(tools.accounts!.execute).not.toHaveBeenCalled();
  expect(tools.transfer_between_accounts!.execute).not.toHaveBeenCalled();
});

it("accepts an upgrade and adds a bag on the flights that are booked", async () => {
  expect(await change("northwind.upgrade", airline())).toMatchObject({
    call: "accept_upgrade",
    args: { booking_reference: "NW7K2P", offer_id: "upg_1" },
    because: expect.stringContaining("upgrade offer on NA 118"),
  });
  expect(await change("northwind.upgrade-na999", airline())).toEqual({
    say: "NA 999 isn't in your bookings. Your flights are NA 402 and NA 118.",
  });
  expect(await change("northwind.bag-na402", airline())).toMatchObject({
    call: "add_baggage",
    args: { flight_id: "flt_na402", additional_pieces: 1 },
  });
  expect(await change("northwind.three-bags", airline())).toEqual({
    say: "The demo adds 1 or 2 checked bags at a time; you asked for 3.",
  });
});

it("asks which flight a bag goes on, with a button for each booked one", async () => {
  for (const id of ["northwind.add-bag", "northwind.bag-18-may"])
    expect(await change(id, airline())).toEqual({
      say: "Which flight should the bag go on? Your flights are NA 402 and NA 118.",
      next: ["northwind.bag-na402", "northwind.bag-na118"],
    });
  // Each button runs its own plan.
  expect(await change("northwind.bag-na118", airline())).toMatchObject({
    args: { flight_id: "flt_na118" },
  });
  // One flight booked: it goes there, with no question.
  const robin = airline([{ id: "flt_na274", flight_number: "NA 274" }]);
  expect(await change("northwind.add-bag", robin)).toMatchObject({
    args: { flight_id: "flt_na274", additional_pieces: 1 },
  });
  // Booked flights the demo has no example for get no button.
  const other = airline([
    { id: "flt_a", flight_number: "NA 274" },
    { id: "flt_b", flight_number: "NA 118" },
  ]);
  expect(await change("northwind.add-bag", other)).toMatchObject({
    next: ["northwind.bag-na118"],
  });
});

it("says so when the account can't be read, instead of planning from nothing", async () => {
  for (const [tools, name, id] of [
    [bank(), "recipients", "harborline.beacon-125"],
    [bank(), "accounts", "harborline.transfer-500"],
    [restaurant(), "menu", "lantern.add-matcha"],
    [restaurant(), "my_orders", "lantern.add-matcha"],
    [restaurant(), "delivery_slots", "lantern.move-to-sunday"],
    [airline(), "upcoming_trips", "northwind.bag-na402"],
  ] as const) {
    tools[name] = tool({ error: "insufficient_scope" });
    expect(await change(id, tools)).toEqual({
      say: "The demo couldn't read your account to prepare this change: your access to this Company doesn't include the permission it needs. It didn't ask the Company for the change. Sign in again and keep every permission ticked on the Company's consent page.",
    });
  }
});

it("prepares a change only with the tools of its kind", async () => {
  expect(demoChangeKind(plan("lantern.add-matcha"), restaurant())).toBe(
    "order",
  );
  expect(demoChangeKind(plan("lantern.add-matcha"), bank())).toBeUndefined();
  expect(demoChangeKind(plan("lantern.menu"), restaurant())).toBeUndefined();
  expect(await change("northwind.upgrade", bank())).toBeUndefined();
});

it("never says a change is held for approval when it wasn't sent", () => {
  const prepared = {
    call: "transfer_between_accounts",
    args: {},
    because: "The demo read your accounts and asked to transfer $500.00.",
  };
  const show = vi.fn((answer: unknown) => JSON.stringify(answer, null, 2));
  // Signed in to read only: the request stops before the Company.
  const refused = demoChangeReply(
    prepared,
    {
      error: "insufficient_scope",
      instruction: "Ask the user to choose Request change permission.",
    },
    show,
  );
  // Nothing of the Company's to show, in lines or as data.
  expect(show).not.toHaveBeenCalled();
  expect(refused).toContain("didn't send it to the Company");
  expect(refused).toContain("asks you next for the change permission");
  expect(refused).not.toContain("Request change permission");
  expect(refused).not.toContain("asked to transfer");
  expect(refused).not.toContain("until you click Approve");
  expect(refused).not.toContain("Ask the user");
  // Sent and held: the Company's answer, and what happens next.
  const held = demoChangeReply(
    prepared,
    { status: "approval_required", operation_id: "op_1" },
    show,
  );
  expect(held).toContain("asked to transfer $500.00");
  expect(held).toContain('"operation_id": "op_1"');
  expect(held).toContain("until you approve it");
  // Asked for again while its approval's outcome is unknown (Operations v3
  // §7): the card offers only Retry, so there is no Approve to click.
  const unknown = demoChangeReply(
    prepared,
    { status: "outcome_unknown", operation_id: "op_1" },
    readable,
  );
  expect(unknown).toContain("asked to transfer $500.00");
  expect(unknown).toContain("its outcome is unknown");
  expect(unknown).toContain("Retry that same approval");
  // Demo mode reads no words: the outcome is settled on the proposal itself.
  expect(unknown).not.toMatch(/It was done|It wasn't done|say what you found/);
  expect(unknown).toContain("the proposal itself");
  expect(unknown).not.toContain("until you");
  expect(unknown).not.toContain("click Approve");
});

it("says Iris approved the change once the standing instruction did, not that it is held", () => {
  const prepared = {
    call: "change_order",
    args: {},
    because:
      "The demo read your scheduled order ord_LNB1001 and asked for: add 1 × Matcha ice cream.",
  };
  const summary = "Change order ord_LNB1001. New total USD 43.00.";
  const result = { status: "approval_required", operation_id: "op_1", summary };
  const text = demoChangeReply(prepared, result, readable);
  const data = JSON.stringify(result);
  const waits =
    "The Company holds the change until you approve it. For natural-language reasoning, select a model.";
  expect(text.endsWith(waits)).toBe(true);
  // While it waits for the person, or after they approved it themselves,
  // the answer stays as it was written.
  expect(demoChangeReplyNow(text, data, () => false)).toBe(text);
  // Approved by Iris: nothing is held, and there is no Approve to click.
  const approved = vi.fn((id: string) => id === "op_1");
  const now = demoChangeReplyNow(text, data, approved);
  expect(approved).toHaveBeenCalledWith("op_1");
  expect(now).toBe(
    `${prepared.because}\n\nThe company answered:\n\nThe company held this change until it was approved:\n${summary}\n\nIris approved this change on your standing instruction, so there is nothing for you to approve. For natural-language reasoning, select a model.`,
  );
  // An answer stored before it was reworded is read the same way.
  const stored = text.replace(
    "The Company holds the change until you approve it.",
    "The Company holds a change until you click Approve.",
  );
  expect(demoChangeReplyNow(stored, data, approved)).toBe(now);
  // Another operation was approved, not this answer's.
  expect(demoChangeReplyNow(text, data, (id) => id === "op_2")).toBe(text);
  // Only the demo's own sentences change, never the same words in a
  // Company's summary.
  const quoting = demoChangeReply(
    prepared,
    {
      ...result,
      summary: "The Company holds a change until you click Approve. Really.",
    },
    readable,
  );
  expect(demoChangeReplyNow(quoting, data, () => true)).toContain(
    "approved:\nThe Company holds a change until you click Approve. Really.\n\nIris approved this change",
  );
  // An answer that proposed nothing, or whose data is missing or cut short,
  // is left as it is.
  for (const other of [undefined, "", "{", "null", '{"orders":[]}'])
    expect(demoChangeReplyNow(text, other, () => true)).toBe(text);
  expect(demoChangeReplyNow("Your orders: none.", data, () => true)).toBe(
    "Your orders: none.",
  );
});
