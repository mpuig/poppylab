import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  DEMO_EXAMPLES,
  DEMO_SUGGESTIONS,
  demoExampleAt,
  demoExampleById,
  demoExamplesFor,
  demoGuidedReply,
} from "./demo-examples";
import { SAYS_YES, yesOrNo } from "./typed-answers";

const ids = (message: string) => demoExamplesFor(message).map((e) => e.id);

it("has every suggestion demo mode shows, for its Company", () => {
  for (const [company, c] of Object.entries(DEMO_SUGGESTIONS))
    for (const text of [
      ...c.open,
      ...c.account,
      ...(c.demoChange ? [c.ask] : []),
    ])
      expect(demoExampleAt(text, company), text).toMatchObject({
        company,
        text,
      });
  expect(demoExampleAt("Upgrade my flight to Business.", "northwind")).toEqual({
    id: "northwind.upgrade",
    company: "northwind",
    text: "Upgrade my flight to Business.",
    plan: { upgrade: {} },
  });
  // The demo can't switch a plan: Fernwick's change is no example.
  expect(ids("Switch my EV charger to the flat rate.")).toEqual([]);
});

it("has every message a Learn page has the reader type", () => {
  const folder = join(__dirname, "../../../docs/learn/how-it-works");
  const asked = readdirSync(folder)
    .filter((name) => name.endsWith(".md"))
    .flatMap((name) => [
      ...readFileSync(join(folder, name), "utf8").matchAll(
        /\b(?:types|writes|asks|answers|asks for it):? "([^"]+)"/g,
      ),
    ])
    .map((match) => match[1]!);
  // An answer to a question of the agent's own ("yes", "approve") is read
  // by the typed-answer rules, not by demo mode; so is "yes" in a Direct
  // Conversation, which the Company reads.
  const verbs = Object.values(SAYS_YES).flat();
  const answers = asked.filter((text) => yesOrNo(text, verbs));
  const messages = asked.filter((text) => !answers.includes(text));
  expect(messages.length).toBeGreaterThan(8);
  for (const text of messages) expect(ids(text), text).not.toEqual([]);
});

it("is an example only with the example's own words, whatever the case, the spaces, the quotes or the last punctuation", () => {
  for (const message of [
    "What’s on the menu?",
    "what's on the menu",
    "  WHAT'S   ON THE MENU?! ",
    "“What’s on the menu?”",
  ])
    expect(ids(message)).toEqual(["lantern.menu"]);
  // Any other words are no example, however close, and nothing is read
  // out of them.
  for (const message of [
    "What's on the menu today?",
    "Add a matcha ice cream and move it to Saturday lunchtime.",
    "Transfer $501 from checking to savings.",
    "Add a bag to NA 403.",
    "zq-81 ⟨placeholder⟩",
    "",
  ])
    expect(ids(message), message).toEqual([]);
});

it("has an ID for each example, and its plan by that ID", () => {
  for (const example of DEMO_EXAMPLES)
    expect(demoExampleById(example.id)).toBe(example);
  expect(demoExampleById("lantern.matcha-and-sunday")?.plan).toEqual({
    order: { add: [{ dish: "matcha-ice", quantity: 1 }], day: "Sunday" },
    next: ["lantern.slots"],
  });
  expect(demoExampleById("harborline.beacon-4000")).toMatchObject({
    text: "Pay Beacon Studio $4,000 for November design work",
    plan: {
      payment: {
        to: "Beacon Studio",
        cents: 400000,
        memo: "November design work",
      },
    },
  });
  expect(demoExampleById("no.such-example")).toBeUndefined();
});

it("keeps the follow-ups the demo offers as buttons out of the suggestions", () => {
  const followUps = DEMO_EXAMPLES.filter((e) => e.followUp).map((e) => e.id);
  expect(followUps).toEqual(["harborline.beacon-900", "northwind.bag-na118"]);
  const offered = [
    ...demoGuidedReply([]).choices,
    ...demoGuidedReply(["harborline", "northwind"]).choices,
  ].map((c) => c.message);
  for (const id of followUps)
    expect(offered).not.toContain(demoExampleById(id)!.text);
});

it("answers anything else with the examples of the Companies connected", () => {
  const reply = demoGuidedReply(["northwind"]);
  expect(reply.text).toBe(
    "Demo mode runs these examples, without a model. To ask anything in your own words, choose a model of your own.",
  );
  expect(reply.choices).toEqual([
    { label: "my upcoming trips", message: "my upcoming trips" },
    {
      label: "Upgrade my flight to Business.",
      message: "Upgrade my flight to Business.",
    },
  ]);
  // With none connected, one of each lab Company's, so the list stays short.
  const all = demoGuidedReply([]).choices.map(
    ({ message }) => demoExamplesFor(message)[0]?.company,
  );
  expect(all).toEqual([
    "juniper",
    "lantern",
    "harborline",
    "northwind",
    "fernwick",
  ]);
});

it("tells apart the Companies the same words are an example for", () => {
  expect(demoExamplesFor("my orders").map((e) => e.company)).toEqual([
    "juniper",
    "lantern",
  ]);
  expect(demoExampleAt("my orders", "lantern")?.id).toBe("lantern.my-orders");
  expect(demoExampleAt("my orders", "harborline")).toBeUndefined();
  expect(demoExampleAt("my orders", undefined)).toBeUndefined();
  expect(ids("Transfer $500 from checking to savings")).toEqual([
    "harborline.transfer-500",
  ]);
});

it("has one example across two Companies, offered when both are connected", () => {
  expect(demoExamplesFor("pay my fernwick bill from checking")).toEqual([
    {
      id: "harborline.pay-fernwick-bill",
      company: "harborline",
      with: "fernwick",
      text: "Pay my Fernwick bill from checking.",
      plan: { payBill: true },
    },
  ]);
  const offered = (keys: string[]) =>
    demoGuidedReply(keys).choices.map((c) => c.message);
  expect(offered(["harborline", "fernwick"])).toContain(
    "Pay my Fernwick bill from checking.",
  );
  expect(offered(["harborline"])).not.toContain(
    "Pay my Fernwick bill from checking.",
  );
  expect(offered([])).not.toContain("Pay my Fernwick bill from checking.");
});
