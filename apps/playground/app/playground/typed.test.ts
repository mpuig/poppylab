import { describe, expect, it } from "vitest";
import { askOfChoices, pendingItems } from "@poppy-lab/pap-agent/pending";
import { turnMessages } from "./answers";
import { harborlineUrl, historyToMessages, lanternUrl } from "./companies";
import type { Message } from "./companies";
import { companyFromView, type Operation } from "./company-state";
import {
  autoGoOn,
  choiceMayAskModel,
  liveChoices,
  openQuestion,
  signInOf,
} from "./typed";

const lantern = new URL(lanternUrl).origin;
const harborline = new URL(harborlineUrl).origin;
const signInQuestion: Message = {
  role: "Own",
  text: "Sign in to Harborline Bank to go on with “my account balances”?",
  choices: [
    {
      label: "Sign in to Harborline Bank · read only",
      answer: { signin: { company: harborline, access: "read" } },
    },
  ],
};
const op = (revision = "r1"): Operation => ({
  operation_id: "op_1",
  revision,
  state: "proposed",
  expires_at: new Date(Date.now() + 600000).toISOString(),
  terms: { new_total_cents: 8800, before_total_cents: 7300, currency: "USD" },
});
const company = (operations: Operation[] = []) =>
  companyFromView({
    origin: lantern,
    name: "Lantern Noodle Bar",
    url: lantern,
    operations,
  });
const approvalQuestion = (revision = "r1"): Message => ({
  role: "Own",
  text: "Lantern Noodle Bar proposes a change to your order. Approve it?",
  choices: [
    {
      label: "Approve $88.00",
      answer: {
        approve: { company: lantern, proposal: "op_1", revision },
      },
    },
    {
      label: "Decline this change",
      answer: {
        decline: { company: lantern, proposal: "op_1", revision },
      },
    },
  ],
});

describe("Iris's question about a sign-in, as the page has it", () => {
  it("is the last thing said, and its button opens the sign-in it names", () => {
    expect(openQuestion([signInQuestion])).toEqual(signInQuestion.choices);
    expect(signInOf(signInQuestion.choices![0]!)).toEqual({
      company: harborline,
      access: "read",
    });
    // Not once something follows it.
    const later: Message = { role: "You", text: "my balances" };
    expect(openQuestion([signInQuestion, later])).toBeUndefined();
    // A button that opens nothing.
    expect(signInOf(approvalQuestion().choices![0]!)).toBeUndefined();
  });

  it("reads the question a chat answer brings, as the page shows it", () => {
    const shown = turnMessages({
      text: "Sign in first.",
      mode: "demo",
      from: { origin: harborline, name: "Harborline Bank" },
      question: {
        text: signInQuestion.text,
        choices: signInQuestion.choices!,
      },
    });
    expect(shown.at(-1)).toMatchObject({
      role: "Own",
      text: signInQuestion.text,
      choices: signInQuestion.choices,
    });
    expect(openQuestion(shown)).toEqual(signInQuestion.choices);
  });
});

describe("which buttons take the free model's browser check", () => {
  const ref = { company: lantern, proposal: "op_1", revision: "r1" };
  it("a decision's, which can go on with a message that waited, and a request's", () => {
    for (const answer of [
      { approve: ref },
      { decline: ref },
      { signout: lantern },
      { company: lantern },
      { resume: lantern },
    ])
      expect(choiceMayAskModel(answer), JSON.stringify(answer)).toBe(true);
  });

  it("not one that only does what it says, or a demo example's", () => {
    for (const answer of [
      { wait: ref },
      { signin: { company: lantern, access: "read" } },
      { keep: [lantern] },
      { message: "What's on the menu?", company: lantern },
    ])
      expect(choiceMayAskModel(answer), JSON.stringify(answer)).toBe(false);
  });
});

describe("going on by itself after a read's sign-in", () => {
  const resume = { label: "Yes, go on", answer: { resume: lantern } };
  it("sends the answer when Iris said it goes on, and not when it asks", () => {
    expect(
      autoGoOn([
        {
          role: "assistant",
          content:
            "I can read Lantern Noodle Bar now. Going on with “my orders”.",
          goOn: { request: "my orders", until: 1, auto: true },
          choices: [resume],
        },
      ]),
    ).toEqual({ resume: lantern });
    expect(
      autoGoOn([
        {
          role: "assistant",
          content: "Shall I go on?",
          goOn: { request: "x", until: 1 },
          choices: [resume],
        },
      ]),
    ).toBeUndefined();
    expect(autoGoOn(undefined)).toBeUndefined();
  });
});

describe("the buttons under a question about a proposal", () => {
  it("go once the proposal no longer waits at that revision", () => {
    const question = approvalQuestion();
    expect(liveChoices(question.choices!, [company([op()])])).toHaveLength(2);
    // Approved on its card, or by a standing instruction.
    expect(
      liveChoices(question.choices!, [
        company([{ ...op(), state: "succeeded" }]),
      ]),
    ).toEqual([]);
    // New terms: the question was about the old ones.
    expect(liveChoices(question.choices!, [company([op("r2")])])).toEqual([]);
    // Other buttons stay.
    expect(liveChoices(signInQuestion.choices!, [])).toHaveLength(1);
  });

  it("leave the one that keeps it waiting once it no longer waits", () => {
    const keep = [
      {
        label: "Leave it waiting",
        answer: {
          wait: { company: lantern, proposal: "op_1", revision: "r1" },
        },
      },
    ];
    expect(liveChoices(keep, [company([op()])])).toHaveLength(1);
    expect(
      liveChoices(keep, [company([{ ...op(), state: "declined" }])]),
    ).toEqual([]);
    expect(liveChoices(keep, [company([op("r2")])])).toEqual([]);
  });
});

describe("Iris's open question, however it reached the page", () => {
  const goOn = {
    label: "Sí, sigue",
    answer: { resume: lantern },
  };
  const text = "Ya has iniciado sesión en Lantern Noodle Bar. ¿Sigo con «x»?";
  const waiting = (messages: Message[]) =>
    pendingItems(
      "run_1",
      [
        {
          company: { origin: lantern, name: "Lantern Noodle Bar" },
          operations: [],
        },
      ],
      askOfChoices(openQuestion(messages)),
    ).map((item) => item.kind);

  it("counts it live, from the chat's answer", () => {
    expect(waiting([{ role: "Own", text, choices: [goOn] }])).toEqual([
      "question",
    ]);
  });

  it("counts it from the server's history: after a sign-in completes, or a reload", () => {
    const messages = historyToMessages([
      { role: "user", content: "x" },
      { role: "assistant", content: text, choices: [goOn] },
    ]);
    expect(openQuestion(messages)).toEqual([goOn]);
    expect(waiting(messages)).toEqual(["question"]);
    // Not once something follows it.
    expect(
      waiting([...messages, { role: "You", text: "show the menu" }]),
    ).toEqual([]);
  });
});
