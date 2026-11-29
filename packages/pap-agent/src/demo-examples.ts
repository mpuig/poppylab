/**
 * Demo mode's scripted examples. With no model, Iris runs only these
 * messages: the suggestions the playground offers for each lab Company and
 * the messages the Learn pages tell the reader to type. Any other message
 * gets one answer of Iris's own (`demoGuidedReply`), which offers them.
 *
 * Each example still runs through the demo's rules (`demo-changes.ts`, the
 * chat route): this list decides only which messages reach them.
 */
import type { LabSite } from "@poppy-lab/pap-core";

/** One scripted message demo mode runs, and the lab Company it is for. */
export type DemoExample = {
  /** The lab Company's key, as `labSites` names it ("juniper", "lantern"…). */
  company: string;
  /**
   * For an example across two Companies: the other one's key, which the
   * task uses first (it reads there, then acts at `company`).
   */
  with?: string;
  /** The message, as the chip or the Learn page writes it. */
  text: string;
};

/**
 * The requests a channel suggests trying at each lab Company, by the lab's
 * key for it: `open` needs no account, `account` reads one, `ask` changes
 * it. Every phrase was checked against the demo's rules, and `demoChange`
 * says the rules can prepare that Company's change (`demo-changes.ts`).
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
    // The first reads through the ESPI-shaped tools: with Use ESPI on in
    // demo mode (`demo-espi.ts`), or with a model.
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

/**
 * The suggestions demo mode shows for each Company, in the order it shows
 * them: public requests, account requests, and the change where the demo
 * can propose it.
 */
const SUGGESTED: readonly DemoExample[] = Object.entries(
  DEMO_SUGGESTIONS,
).flatMap(([company, c]) =>
  [...c.open, ...c.account, ...(c.demoChange ? [c.ask] : [])].map((text) => ({
    company,
    text,
  })),
);

/**
 * What the Learn pages have the reader type in demo mode, as their steps
 * and screenshots write it, and what the demo's own answers suggest
 * trying. Each one must go on doing what the page shows.
 */
const WRITTEN: readonly DemoExample[] = [
  // Connecting to a company, Signing in and giving permission.
  { company: "juniper", text: "Show my orders" },
  { company: "juniper", text: "Show my deliveries" },
  // The demo's own answer at Juniper says to try these.
  { company: "juniper", text: "my basket" },
  { company: "juniper", text: "set apples in my basket to 2" },
  { company: "juniper", text: "checkout on Saturday" },
  // Changing an order, Letting the agent approve for you, When something
  // goes wrong, When the company can't do it, Getting help from the
  // company, Talking to the company yourself.
  { company: "lantern", text: "Show my orders" },
  { company: "lantern", text: "Add a matcha ice cream" },
  { company: "lantern", text: "Add 2 pork gyoza" },
  { company: "lantern", text: "Move it to Sunday lunchtime" },
  { company: "lantern", text: "Remove the pork gyoza from my order." },
  { company: "lantern", text: "Show me the excluded_tasks list." },
  { company: "lantern", text: "Pay for my order with a gift card." },
  { company: "lantern", text: "customer service" },
  { company: "lantern", text: "My last order never arrived." },
  { company: "lantern", text: "I would like to talk to someone at Lantern." },
  // Moving money, Letting the agent approve for you, When something goes
  // wrong. The last four are named in the pages' prose with their amounts.
  { company: "harborline", text: "Transfer $1,000 from checking to savings." },
  {
    company: "harborline",
    text: "Send Beacon Studio $125 for the quarterly report.",
  },
  { company: "harborline", text: "Transfer $25 from checking to savings." },
  {
    company: "harborline",
    text: "Send Beacon Studio $4,500 for the December invoice.",
  },
  { company: "harborline", text: "Pay my old landlord $900." },
  { company: "harborline", text: "Transfer $3,000 from checking to savings." },
  {
    company: "harborline",
    text: "Pay Beacon Studio $4,000 for November design work",
  },
  {
    company: "harborline",
    text: "Pay Beacon Studio $5,000 for November design work",
  },
  {
    company: "harborline",
    text: "Pay Beacon Studio $6,000 for November design work",
  },
  // Changing a trip.
  { company: "northwind", text: "Is there an upgrade available on my trip?" },
  { company: "northwind", text: "Upgrade my NA 118 flight to Business." },
  { company: "northwind", text: "Add a bag." },
  { company: "northwind", text: "Add a bag to NA 402." },
  { company: "northwind", text: "add 3 bags to NA 402" },
  { company: "northwind", text: "Add a bag to my flight on 18 May" },
  { company: "northwind", text: "upgrade NA 999" },
  // Paying a bill from another company: read at Fernwick, paid at
  // Harborline (`demo-pay-bill.ts`).
  {
    company: "harborline",
    with: "fernwick",
    text: "Pay my Fernwick bill from checking.",
  },
];

export const DEMO_EXAMPLES: readonly DemoExample[] = [...SUGGESTED, ...WRITTEN];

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

/** The example a message is, matched after folding case, spaces, quotes and end punctuation; undefined when it is none. */
export function demoExampleFor(message: string): DemoExample | undefined {
  return byText.get(folded(message))?.[0];
}

/**
 * Every Company a message is an example for, in the table's order: the
 * same words ("my orders") can be an example at several. With `offered`,
 * the keys of the Companies the deployment's catalog offers, only the
 * examples whose Companies it offers, both of them for one across two.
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
  const across = WRITTEN.filter(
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
