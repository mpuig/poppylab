/**
 * Demo mode's scripted examples. With no model, Iris runs only these
 * messages: the suggestions the playground offers for each lab Company,
 * the messages the Learn pages tell the reader to type, and the follow-ups
 * the demo's own answers offer as buttons. Any other message gets one
 * answer of Iris's own (`demoGuidedReply`), which offers them.
 *
 * Each example carries its scripted plan, under its ID: the tool it calls
 * and the exact values it calls it with, or the change it prepares from
 * what it reads of the account first (`chat-demo.ts`, `demo-changes.ts`).
 * No rule reads the User's words: a message is an example only when it
 * has the example's own words (`demoExamplesFor`), and then its plan runs.
 */
import type { LabSite } from "@poppy-lab/pap-core";

/**
 * What an example does, written out in full. Every identifier in it is
 * checked against what the demo reads at the Company before anything is
 * asked for, and every change still waits for the User's approval.
 */
export type DemoPlan = {
  /**
   * Examples to offer as buttons after this one's answer, by their IDs:
   * what to try next, or the answers to the question the demo asks (the
   * flight a bag goes on, who to pay), of which only those the account
   * allows are offered.
   */
  next?: readonly string[];
} & (
  | {
      /** One of the Company's tools, with these exact arguments. */
      call: string;
      args?: Readonly<Record<string, unknown>>;
      /** With Use FDX on, the FDX-shaped read in its place. */
      fdx?: "balances" | "transactions";
      /** With Use ESPI on, the ESPI-shaped read in its place. */
      espi?: "usage" | "bills";
    }
  | {
      /** A change to the scheduled order, by the menu's dish IDs. */
      order: {
        add?: ReadonlyArray<{ dish: string; quantity: number }>;
        remove?: readonly string[];
        /** The day's first delivery slot, by the weekday its label starts with. */
        day?: string;
      };
    }
  | {
      /** A transfer between two of the User's accounts, by their type. */
      transfer: { cents: number; from: string; to: string };
    }
  | {
      /**
       * A payment from checking to the active saved recipient whose name
       * begins with `to`, with `memo` as what it is for.
       */
      payment: { to: string; cents: number; memo?: string };
    }
  | {
      /** Accept the upgrade offer, on `flight` when it names one. */
      upgrade: { flight?: string };
    }
  | {
      /** Add checked bags, on `flight` when it names one. */
      bag: { pieces: number; flight?: string };
    }
  | {
      /** A structured request to the Company's agent. */
      agent: "help" | "person" | "not-delivered";
    }
  | {
      /** The demo's one fixed feedback report (§9.3). */
      feedback: true;
    }
  | {
      /** The bill read at `with`, paid at `company` (`demo-pay-bill.ts`). */
      payBill: true;
    }
);

/** One scripted message demo mode runs, and the lab Company it is for. */
export type DemoExample = {
  /** The example's own ID, which its plan goes by. */
  id: string;
  /** The lab Company's key, as `labSites` names it ("juniper", "lantern"…). */
  company: string;
  /**
   * For an example across two Companies: the other one's key, which the
   * task uses first (it reads there, then acts at `company`).
   */
  with?: string;
  /** The message, as the button or the Learn page writes it. */
  text: string;
  plan: DemoPlan;
  /**
   * Offered only as a button under one of the demo's answers, never among
   * the suggestions.
   */
  followUp?: true;
};

/**
 * The requests a channel suggests trying at each lab Company, by the lab's
 * key for it: `open` needs no account, `account` reads one, `ask` changes
 * it. Each is an example below, and `demoChange` says the demo can prepare
 * that Company's change.
 */
export const DEMO_SUGGESTIONS = {
  juniper: {
    open: ["What are your products?", "When do you deliver?"],
    account: ["my deliveries", "my orders"],
    ask: "Move my recurring delivery to Saturday.",
    demoChange: true,
  },
  lantern: {
    open: ["What’s on the menu?", "Which delivery slots are there?"],
    account: ["my orders"],
    ask: "Add a matcha ice cream and move it to Sunday lunchtime.",
    demoChange: true,
  },
  harborline: {
    open: [],
    account: ["my account balances", "my recent transactions"],
    ask: "Transfer $500 from checking to savings.",
    demoChange: true,
  },
  northwind: {
    open: [],
    account: ["my upcoming trips"],
    // No flight number: Elena's offer is on NA 118 and Robin's on NA 274,
    // and the agent doesn't know which of them signed in.
    ask: "Upgrade my flight to Business.",
    demoChange: true,
  },
  fernwick: {
    open: [],
    // The first reads through the ESPI-shaped tools with Use ESPI on, in
    // demo mode or with a model.
    account: ["How much electricity did my EV use last week?", "my bills"],
    ask: "Switch my EV charger to the flat rate.",
    demoChange: false,
  },
} as const satisfies Partial<
  Record<
    LabSite,
    {
      open: readonly string[];
      account: readonly string[];
      ask: string;
      demoChange: boolean;
    }
  >
>;

/** What Juniper's answers offer to try next. */
const JUNIPER_NEXT = [
  "juniper.my-basket",
  "juniper.apples-to-2",
  "juniper.checkout-saturday",
  "juniper.my-orders",
  "juniper.my-deliveries",
];
const juniper = (
  id: string,
  text: string,
  call: string,
  args?: Record<string, unknown>,
): DemoExample => ({
  id: `juniper.${id}`,
  company: "juniper",
  text,
  plan: { call, ...(args ? { args } : {}), next: JUNIPER_NEXT },
});
const at =
  (company: string) =>
  (id: string, text: string, plan: DemoPlan, followUp?: true): DemoExample => ({
    id: `${company}.${id}`,
    company,
    text,
    plan,
    ...(followUp ? { followUp } : {}),
  });
const lantern = at("lantern");
const harborline = at("harborline");
const northwind = at("northwind");
const fernwick = at("fernwick");
/** The flights a bag can go on, for the question which. */
const BAG_ON = ["northwind.bag-na402", "northwind.bag-na118"];

/**
 * Every example, each Company's suggestions first. Besides them: what the
 * Learn pages have the reader type, as their steps and screenshots write
 * it, each of which must go on doing what the page shows; and the
 * follow-ups the demo's answers offer.
 */
export const DEMO_EXAMPLES: readonly DemoExample[] = [
  juniper("products", "What are your products?", "list_products"),
  juniper("delivery-days", "When do you deliver?", "delivery_info"),
  juniper("my-deliveries", "my deliveries", "my_deliveries"),
  juniper("my-orders", "my orders", "my_orders"),
  juniper(
    "move-delivery",
    "Move my recurring delivery to Saturday.",
    "propose_delivery_change",
    // Every delivery from now on (`x-poppy-change-scope`).
    { day: "Saturday", user_asked_for: "every_occurrence" },
  ),
  // Connecting to a company, Signing in and giving permission.
  juniper("show-orders", "Show my orders", "my_orders"),
  juniper("show-deliveries", "Show my deliveries", "my_deliveries"),
  // What Juniper's answers offer next. A quantity is the new total.
  juniper("my-basket", "my basket", "my_basket"),
  juniper(
    "apples-to-2",
    "set apples in my basket to 2",
    "propose_basket_quantity",
    { product_id: "apples", quantity: 2 },
  ),
  juniper("checkout-saturday", "checkout on Saturday", "propose_checkout", {
    day: "Saturday",
  }),

  lantern("menu", "What’s on the menu?", { call: "menu" }),
  lantern("slots", "Which delivery slots are there?", {
    call: "delivery_slots",
  }),
  lantern("my-orders", "my orders", { call: "my_orders" }),
  lantern(
    "matcha-and-sunday",
    "Add a matcha ice cream and move it to Sunday lunchtime.",
    {
      order: { add: [{ dish: "matcha-ice", quantity: 1 }], day: "Sunday" },
      next: ["lantern.slots"],
    },
  ),
  // Changing an order, Letting the agent approve for you, When something
  // goes wrong, When the company can't do it, Getting help from the
  // company, Talking to the company yourself.
  lantern("show-orders", "Show my orders", { call: "my_orders" }),
  lantern("add-matcha", "Add a matcha ice cream", {
    order: { add: [{ dish: "matcha-ice", quantity: 1 }] },
  }),
  // Counted as the menu lists the dish: two of "Pork gyoza (6)".
  lantern("add-pork-gyoza", "Add 2 pork gyoza", {
    order: { add: [{ dish: "pork-gyoza", quantity: 2 }] },
  }),
  lantern("move-to-sunday", "Move it to Sunday lunchtime", {
    order: { day: "Sunday" },
    next: ["lantern.slots"],
  }),
  lantern("remove-pork-gyoza", "Remove the pork gyoza from my order.", {
    order: { remove: ["pork-gyoza"] },
  }),
  lantern("excluded-tasks", "Show me the excluded_tasks list.", {
    call: "excluded_tasks",
  }),
  lantern("feedback", "Pay for my order with a gift card.", {
    feedback: true,
  }),
  lantern("customer-service", "customer service", { agent: "help" }),
  lantern("never-arrived", "My last order never arrived.", {
    agent: "not-delivered",
  }),
  lantern("talk-to-someone", "I would like to talk to someone at Lantern.", {
    agent: "person",
  }),

  harborline("balances", "my account balances", {
    call: "accounts",
    fdx: "balances",
  }),
  harborline("transactions", "my recent transactions", {
    call: "transactions",
    fdx: "transactions",
  }),
  harborline("transfer-500", "Transfer $500 from checking to savings.", {
    transfer: { cents: 50000, from: "checking", to: "savings" },
  }),
  // Moving money, Letting the agent approve for you, When something goes
  // wrong. The last four are named in the pages' prose with their amounts.
  harborline("transfer-1000", "Transfer $1,000 from checking to savings.", {
    transfer: { cents: 100000, from: "checking", to: "savings" },
  }),
  harborline(
    "beacon-125",
    "Send Beacon Studio $125 for the quarterly report.",
    {
      payment: {
        to: "Beacon Studio",
        cents: 12500,
        memo: "the quarterly report",
      },
    },
  ),
  harborline("transfer-25", "Transfer $25 from checking to savings.", {
    transfer: { cents: 2500, from: "checking", to: "savings" },
  }),
  harborline(
    "beacon-4500",
    "Send Beacon Studio $4,500 for the December invoice.",
    {
      payment: {
        to: "Beacon Studio",
        cents: 450000,
        memo: "the December invoice",
      },
    },
  ),
  // No saved recipient is called that: the demo asks who, with a button
  // for each active recipient it has an example for.
  harborline("old-landlord", "Pay my old landlord $900.", {
    payment: { to: "old landlord", cents: 90000 },
    next: ["harborline.beacon-900"],
  }),
  harborline(
    "beacon-900",
    "Pay Beacon Studio $900.",
    { payment: { to: "Beacon Studio", cents: 90000 } },
    true,
  ),
  // More than the bank takes in one request: the demo offers less.
  harborline("transfer-3000", "Transfer $3,000 from checking to savings.", {
    transfer: { cents: 300000, from: "checking", to: "savings" },
    next: ["harborline.transfer-500", "harborline.transfer-1000"],
  }),
  ...[4000, 5000, 6000].map((dollars) =>
    harborline(
      `beacon-${dollars}`,
      `Pay Beacon Studio $${dollars.toLocaleString("en-US")} for November design work`,
      {
        payment: {
          to: "Beacon Studio",
          cents: dollars * 100,
          memo: "November design work",
        },
      },
    ),
  ),
  // Paying a bill from another company: read at Fernwick, paid at
  // Harborline (`demo-pay-bill.ts`).
  {
    id: "harborline.pay-fernwick-bill",
    company: "harborline",
    with: "fernwick",
    text: "Pay my Fernwick bill from checking.",
    plan: { payBill: true },
  },

  northwind("trips", "my upcoming trips", { call: "upcoming_trips" }),
  northwind("upgrade", "Upgrade my flight to Business.", { upgrade: {} }),
  // Changing a trip. A question about an upgrade only reads the trip.
  northwind("upgrade-available", "Is there an upgrade available on my trip?", {
    call: "upcoming_trips",
  }),
  northwind("upgrade-na118", "Upgrade my NA 118 flight to Business.", {
    upgrade: { flight: "NA 118" },
  }),
  // A bag goes on one flight: with several booked, the demo asks which.
  northwind("add-bag", "Add a bag.", { bag: { pieces: 1 }, next: BAG_ON }),
  northwind("bag-na402", "Add a bag to NA 402.", {
    bag: { pieces: 1, flight: "NA 402" },
  }),
  northwind(
    "bag-na118",
    "Add a bag to NA 118.",
    { bag: { pieces: 1, flight: "NA 118" } },
    true,
  ),
  northwind("three-bags", "add 3 bags to NA 402", {
    bag: { pieces: 3, flight: "NA 402" },
  }),
  // Both of Elena's flights are on 18 May.
  northwind("bag-18-may", "Add a bag to my flight on 18 May", {
    bag: { pieces: 1 },
    next: BAG_ON,
  }),
  northwind("upgrade-na999", "upgrade NA 999", {
    upgrade: { flight: "NA 999" },
  }),

  fernwick("ev-usage", "How much electricity did my EV use last week?", {
    call: "account",
    espi: "usage",
  }),
  fernwick("bills", "my bills", { call: "bills", espi: "bills" }),
];

const byId = new Map(DEMO_EXAMPLES.map((example) => [example.id, example]));

/** The example with this ID; undefined for any other. */
export const demoExampleById = (id: string) => byId.get(id);

/**
 * The suggestions demo mode shows for each Company, in the order it shows
 * them: public requests, account requests, and the change where the demo
 * can propose it.
 */
const SUGGESTED: readonly DemoExample[] = Object.entries(
  DEMO_SUGGESTIONS,
).flatMap(([company, c]) =>
  [...c.open, ...c.account, ...(c.demoChange ? [c.ask] : [])].flatMap((text) =>
    DEMO_EXAMPLES.filter((e) => e.company === company && e.text === text),
  ),
);

/**
 * A message as the examples are compared: case, runs of spaces, curly or
 * straight quotes and the punctuation it ends with don't count, so "what’s
 * on the menu" is "What's on the menu?".
 */
const folded = (message: string) =>
  message
    .normalize("NFC")
    .toLowerCase()
    .replace(/[‘’`]/g, "'")
    .replace(/[“”"]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\s.!?…]+$/, "")
    .replace(/^'+|'+$/g, "")
    .trim();

const byText = new Map<string, DemoExample[]>();
for (const example of DEMO_EXAMPLES) {
  const key = folded(example.text);
  const same = byText.get(key) ?? [];
  if (!same.some((e) => e.company === example.company)) same.push(example);
  byText.set(key, same);
}

/**
 * Every Company a message is an example for, in the table's order: the
 * same words ("my orders") can be an example at several. A message is one
 * only when it has the example's own words, matched after folding case,
 * spaces, quotes and end punctuation. With `offered`, the keys of the
 * Companies the deployment's catalog offers, only the examples whose
 * Companies it offers, both of them for one across two.
 */
export function demoExamplesFor(
  message: string,
  offered?: readonly string[],
): DemoExample[] {
  return (byText.get(folded(message)) ?? []).filter(
    (example) =>
      !offered ||
      (offered.includes(example.company) &&
        (!example.with || offered.includes(example.with))),
  );
}

/** The example a message is at this lab Company, by its key; undefined for none. */
export const demoExampleAt = (message: string, company: string | undefined) =>
  company === undefined
    ? undefined
    : demoExamplesFor(message).find((example) => example.company === company);

/**
 * Iris's own answer, in demo mode, to a message that is no example: one
 * plain line saying demo mode runs these examples and a model can be asked
 * anything, and as choices the suggested examples of the given Companies
 * (with none connected, the first suggestion of each Company, so the
 * list stays short). Each choice sends its `message` as the User's words,
 * as a suggestion does.
 *
 * `offered` are the keys of the Companies the deployment's catalog
 * offers (`company-catalog.ts`): only their examples are offered. With
 * none of them, demo mode has nothing to run, and says so.
 */
export function demoGuidedReply(
  companies: string[],
  offered?: readonly string[],
): {
  text: string;
  choices: { label: string; message: string }[];
} {
  const runnable = offered
    ? SUGGESTED.filter((example) => offered.includes(example.company))
    : SUGGESTED;
  if (!runnable.length)
    return {
      text: "Demo mode runs scripted examples, and none of them is for a company offered here. To ask anything in your own words, choose a model of your own.",
      choices: [],
    };
  const shown = companies.length
    ? runnable.filter((example) => companies.includes(example.company))
    : runnable.filter(
        (example, i) =>
          runnable.findIndex((e) => e.company === example.company) === i,
      );
  // An example across two Companies, when both are in the conversation.
  const across = DEMO_EXAMPLES.filter(
    (example) =>
      example.with &&
      companies.includes(example.with) &&
      companies.includes(example.company),
  );
  const choices = [...shown, ...across].map((example) => ({
    label: example.text,
    message: example.text,
  }));
  return {
    text: "Demo mode runs these examples, without a model. To ask anything in your own words, choose a model of your own.",
    choices,
  };
}
