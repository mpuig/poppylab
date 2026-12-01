import { describe, expect, it } from "vitest";
import { askOfChoices, pendingItems } from "@poppy-lab/pap-agent/pending";
import { turnMessages } from "./answers";
import {
  harborlineUrl,
  historyToMessages,
  labCompanies,
  lanternUrl,
} from "./companies";
import type { Message } from "./companies";
import { companyFromView, type Operation } from "./company-state";
import {
  autoGoOn,
  liveChoices,
  openQuestion,
  signInAnswer,
  typedWithoutModel,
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
const lab = labCompanies.map((c) => ({ url: c.url, name: c.name }));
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

describe("a typed yes to Iris's question about a sign-in, read on the page", () => {
  it.each(["yes", "Yes please", "ok", "sign me in", "go ahead"])(
    "%j opens the sign-in the question named, in the same keystroke",
    (text) => {
      expect(signInAnswer(text, [signInQuestion])).toEqual({
        company: harborline,
        access: "read",
      });
    },
  );

  it.each([
    "no",
    "my account balances",
    "yes and show my transactions",
    "sign in to Lantern",
  ])("%j goes to the server as it is", (text) => {
    expect(signInAnswer(text, [signInQuestion])).toBeUndefined();
  });

  it("reads it only while the question is the last thing said", () => {
    const later: Message = { role: "You", text: "my balances" };
    expect(signInAnswer("yes", [signInQuestion, later])).toBeUndefined();
    expect(openQuestion([signInQuestion, later])).toBeUndefined();
    // A question about something else is the server's to read.
    expect(signInAnswer("yes", [approvalQuestion()])).toBeUndefined();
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
    expect(signInAnswer("yes", shown)).toEqual({
      company: harborline,
      access: "read",
    });
  });
});

describe("what needs no model, and so no browser check", () => {
  const known = (messages: Message[] = [], operations: Operation[] = []) => ({
    messages,
    companies: [company(operations)],
    lab,
  });
  it.each([
    "connect with Harborline",
    "disconnect from Lantern",
    "sign out of Lantern",
  ])("%j is answered by Iris's own rules", (text) => {
    expect(typedWithoutModel(text, known())).toBe(true);
  });

  it.each(["What’s on the menu?", "my orders"])(
    "%j, a demo example typed, is for the selected model: only its button runs the script",
    (text) => {
      expect(typedWithoutModel(text, known())).toBe(false);
    },
  );

  it("an answer to Iris's question needs none; another message does", () => {
    const asked = known([approvalQuestion()], [op()]);
    expect(typedWithoutModel("yes", asked)).toBe(true);
    expect(typedWithoutModel("no thanks", asked)).toBe(true);
    expect(typedWithoutModel("what does it cost?", asked)).toBe(false);
    expect(typedWithoutModel("yes", known([signInQuestion]))).toBe(true);
    expect(typedWithoutModel("tell me a joke", known())).toBe(false);
  });

  it("a decline that asks for more besides needs the model, after the decision", () => {
    const asked = known([approvalQuestion()], [op()]);
    expect(
      typedWithoutModel("no, only this week, keep the weekly day", asked),
    ).toBe(false);
  });

  it("a decision in so many words needs none; a thanks is the model's reading, and waits for the check", () => {
    expect(
      typedWithoutModel("reject the pending change", known([], [op()])),
    ).toBe(true);
    expect(typedWithoutModel("thanks!", known())).toBe(false);
    expect(typedWithoutModel("thanks!", known([], [op()]))).toBe(false);
  });

  it("a bare yes to a proposal that waits, with no question open, needs none after words that asked nothing: Iris asks about it", () => {
    const answered: Message = {
      role: "Agent",
      text: "Lantern sells them by the portion of six.",
    };
    const offered: Message = {
      role: "Agent",
      text: "Lantern sells them by the portion of six. Shall I add one?",
    };
    expect(typedWithoutModel("yes", known([answered], [op()]))).toBe(true);
    // A yes to the model's own question is the model's.
    expect(typedWithoutModel("yes", known([offered], [op()]))).toBe(false);
    // A Company's words are never the agent's question, as on the server.
    const theirs: Message = { role: "Company", text: "Anything else?" };
    expect(typedWithoutModel("yes", known([theirs, answered], [op()]))).toBe(
      true,
    );
    expect(typedWithoutModel("yes", known([answered, theirs], [op()]))).toBe(
      true,
    );
    // A no with no question open answers nothing here.
    expect(typedWithoutModel("no", known([answered], [op()]))).toBe(false);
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
