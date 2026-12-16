/**
 * The User's answer to Iris's question, as a scripted reading of their
 * message gives it (`message-reading.ts`), and what the agent's code does
 * with it: bound to the question open, at the revision it named, and
 * refused whenever the reading can't be taken. The account route's own
 * handler (`actOn`) is replaced: these tests say what reaches it and when
 * nothing does. The messages are placeholders, never a User's own
 * sentences: the model reads the meaning, and the scripted reading says
 * what it found. `conversational.test.ts` in the playground runs the same
 * against the lab's real Companies.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
const acted = vi.hoisted(() => vi.fn());
vi.mock("./account", () => ({ actOn: acted }));
vi.mock("./deployment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./deployment")>()),
  isAccountCompany: () => true,
}));
import {
  askAfter,
  answerQuestion,
  readFirst,
  withoutModel,
} from "./chat-answers";
import { askApproval, before } from "./chat-decisions";
import {
  askNeed,
  askToResume,
  keepRequest,
  signInQuestion,
  type Asking,
} from "./chat-questions";
import type { ChatRequest } from "./chat-body";
import type { HeldTurn } from "./chat-turn";
import {
  parseReading,
  readingInput,
  readingQuestion,
  type Means,
  type Reading,
} from "./message-reading";
import { answering, readingAnswer } from "./reading-fixture";
import { answerLabel, type Answer } from "./company-commands";
import { connected } from "./company-fixture";
import type { Operation, Run } from "./runtime";
import { forgetEarlier, MEMORY_LIMITS } from "./session-memory";
import { rememberedTasks } from "./task-memory";
import { beginTurn, noteKind, recordAsked, recordTurn } from "./transcript";
import type { Caller } from "./web";

const food = "https://food.example";
const bank = "https://bank.example";
const later = () => new Date(Date.now() + 10 * 60000).toISOString();
const order = (revision = "r1"): Operation => ({
  operation_id: "op_food",
  revision,
  state: "proposed",
  expires_at: later(),
  summary: "Reply YES to approve this change.",
  terms: {
    order_id: "ord_1",
    order_version: 1,
    from_slot: "fri-1830",
    to_slot: "fri-1830",
    before_total_cents: 7300,
    new_total_cents: 8800,
    currency: "USD",
  },
  request: { url: `${food}/api/orders/ord_1`, body: {} },
});
const transfer = (): Operation => ({
  operation_id: "op_bank",
  revision: "b1",
  state: "proposed",
  expires_at: later(),
  terms: {
    amount_cents: 50000,
    source_account_id: "acc_checking",
    destination_account_id: "acc_savings",
    source_name: "Checking",
    destination_name: "Savings",
    currency: "USD",
  },
  request: { url: `${bank}/api/transfers`, body: {} },
});

function conversation(...ops: Array<[string, string, Operation]>): Run {
  const connections = [...new Set(ops.map(([origin]) => origin))].map(
    (origin) => {
      const [, name] = ops.find(([o]) => o === origin)!;
      return {
        ...connected(origin, name, "poppy:read poppy:write"),
        operations: Object.fromEntries(
          ops
            .filter(([o]) => o === origin)
            .map(([, , op]) => [op.operation_id, op]),
        ),
      };
    },
  );
  return {
    expires: Date.now() + 60000,
    busy: false,
    calls: 0,
    connections,
    history: [],
  };
}
const ref = (company: string, op: Operation) => ({
  company,
  proposal: op.operation_id,
  revision: op.revision,
});
const turnOf = (run: Run, message: string): HeldTurn => ({
  scope: {
    parts: [],
    stage: "request",
    knewLost: false,
    trace: [],
    did: { changed: false, kept: 0 },
  },
  conversation: run,
  catalog: [],
  provider: "demo",
  modelConfig: { apiKey: undefined, model: undefined },
  message,
  asked: message,
  typed: undefined,
  also: [],
});
const requestOf = (
  written: string,
  more: {
    pressed?: Exclude<Answer, { message: string }>;
    direct?: "say";
    example?: boolean;
  } = {},
): ChatRequest => ({
  body: { companies: true },
  direct: more.direct,
  pressed: more.pressed,
  written,
  example: !!more.example,
  provider: "demo",
  modelConfig: { apiKey: undefined, model: undefined },
  turnstile: undefined,
});
const caller = {} as Caller;
const textOf = (answered: Awaited<ReturnType<typeof answerQuestion>>) =>
  answered && "reply" in answered
    ? (answered.reply.body as { text: string }).text
    : undefined;
const bodyOf = (answered: Awaited<ReturnType<typeof answerQuestion>>) =>
  (answered && "reply" in answered ? answered.reply.body : {}) as {
    text?: string;
    choices?: Array<{ label: string; answer: unknown }>;
    proposals?: unknown;
    signIn?: unknown;
  };

/** A scripted reading: what the model answers, from what it was sent. */
type Script = (question: { prompt: string }) => string | undefined;
/** The reading picks the option that means `means`, `because` its words. */
const picks =
  (
    means: Means,
    because: string,
    more: { about?: string; besides?: string } = {},
  ): Script =>
  (question) =>
    answering(question, means, because, more);

/**
 * The open question as the next message takes it (`chat.ts`): out of the
 * run, for that message alone to answer.
 */
function taken(run: Run) {
  const open = run.asking;
  delete run.asking;
  return open;
}

/**
 * The User typed `words` while `open` was the question: the turn, with
 * the reading a scripted model gave (`null`: no answer in time).
 */
function typed(
  run: Run,
  words: string,
  open: Asking | undefined,
  script: Script | null = () => readingAnswer(),
): HeldTurn {
  const { input, ids, options } = readingInput(run, open, []);
  const answer = script ? script(readingQuestion(input, words)) : undefined;
  return {
    ...turnOf(run, words),
    // A model of the User's own reads the words.
    provider: "anthropic",
    written: words,
    open,
    reading:
      answer === undefined
        ? null
        : parseReading(answer, words, input, ids, options),
  };
}

/** Typed words answered: the reading, then the agent's code. */
async function answer(
  run: Run,
  words: string,
  script: Script | null,
  open: Asking | undefined = taken(run),
) {
  const turn = typed(run, words, open, script);
  return {
    turn,
    answered: await answerQuestion(turn, requestOf(words), open, caller),
  };
}

/** Iris asks about the proposals that wait, as after a turn. */
function asked(run: Run) {
  const waiting = run.connections.flatMap((connection) =>
    Object.values(connection.operations ?? {}).map((op) => ({
      connection,
      op,
    })),
  );
  return askApproval(run, waiting, [], [])!;
}

beforeEach(() => {
  acted.mockReset();
  acted.mockImplementation(
    async (run: Run, connection: Run["connections"][number], body) => {
      if (body.action === "signin")
        return {
          status: 200,
          body: {
            url: `${connection.url}/oauth/authorize?state=s1`,
            consentVersion: 0,
          },
          headers: {},
        };
      if (body.action === "signout") {
        delete connection.accountToken;
        return { status: 200, body: { trace: [] }, headers: {} };
      }
      const op = connection.operations![body.id as string]!;
      op.state = body.action === "approve" ? "succeeded" : "declined";
      return { status: 200, body: { operation: op, trace: [] }, headers: {} };
    },
  );
});

describe("a typed answer to Iris's question about a proposal", () => {
  it.each([
    ["yes", "approve"],
    ["no", "decline"],
  ] as const)(
    "does not dispatch a typed %s for an unfamiliar revision",
    async (words, means) => {
      const op = transfer();
      op.terms!.effective_after = "2030-01-01";
      const run = conversation([bank, "Harborline Bank", op]);
      const question = asked(run);
      expect(question.choices).toEqual([]);
      expect(question.proposals).toEqual([ref(bank, op)]);
      expect(question.text).toContain("Review its exact terms");
      expect(question.spoken).not.toContain("Shall I approve it?");
      const { answered } = await answer(run, words, picks(means, words));
      expect(acted).not.toHaveBeenCalled();
      expect(op.state).toBe("proposed");
      expect(bodyOf(answered).choices).toBeUndefined();
      expect(bodyOf(answered)).toMatchObject({
        text: expect.stringContaining("A chat reply won't confirm it"),
        proposals: [ref(bank, op)],
      });
    },
  );

  it.each(["unfamiliar", "mixed", "tap-only"])(
    "uses exact cards for a %s proposal set",
    async (kind) => {
      const first = transfer();
      const second = transfer();
      second.operation_id = "op_second";
      second.terms!.amount_cents = 80000;
      if (kind === "unfamiliar") first.terms!.effective_after = "2030-01-01";
      if (kind === "tap-only") second.tapOnly = true;
      else second.terms!.effective_after = "2030-02-01";
      const run = conversation(
        [bank, "Archives", first],
        [bank, "Archives", second],
      );
      const question = asked(run);
      expect(question.choices).toEqual([]);
      expect(question.proposals).toEqual([ref(bank, first), ref(bank, second)]);
      for (const copy of [question.text, question.spoken]) {
        expect(copy).toContain("decide on each proposal card, not in chat");
        expect(copy).not.toContain("Which one should I approve");
      }
      const { answered } = await answer(run, "yes", () =>
        readingAnswer({ answer: { unclear: true } }),
      );
      expect(acted).not.toHaveBeenCalled();
      expect(textOf(answered)).toContain(
        "decide on each proposal card, not in chat",
      );
    },
  );

  it("offers distinct approval and decline choices for different transfers at one Company", () => {
    const first = transfer();
    const second = { ...transfer(), operation_id: "op_second" };
    second.terms!.amount_cents = 80000;
    const run = conversation(
      [bank, "Archives", first],
      [bank, "Archives", second],
    );
    const question = asked(run);
    expect(question.text).toContain(
      "Which one should I approve: the $500.00 transfer at Archives or the $800.00 transfer at Archives?",
    );
    expect(question.choices).toEqual([
      {
        label: "Approve the $500.00 transfer at Archives",
        answer: { approve: ref(bank, first) },
      },
      {
        label: "Decline the $500.00 transfer at Archives",
        answer: { decline: ref(bank, first) },
      },
      {
        label: "Approve the $800.00 transfer at Archives",
        answer: { approve: ref(bank, second) },
      },
      {
        label: "Decline the $800.00 transfer at Archives",
        answer: { decline: ref(bank, second) },
      },
    ]);
    for (const button of question.choices)
      expect(answerLabel(run, button.answer, [])).toBe(button.label);
  });

  it.each([
    ["same Company", bank, "Archives", "Archives"],
    ["normalized names", food, "Archives Bank", "Ａrchives  Bank"],
    [
      "clipped names",
      food,
      `${"A".repeat(200)} Bank`,
      `${"A".repeat(200)} Savings`,
    ],
  ])(
    "uses exact cards for equal transfers with %s",
    (_, other, firstName, secondName) => {
      const first = transfer();
      const second = { ...transfer(), operation_id: "op_second" };
      const run = conversation(
        [bank, firstName, first],
        [other, secondName, second],
      );
      const question = asked(run);
      expect(question.proposals).toEqual([
        ref(bank, first),
        ref(other, second),
      ]);
      expect(question.choices).toEqual([]);
      for (const copy of [question.text, question.spoken]) {
        expect(copy).toContain("decide on each proposal card, not in chat");
        expect(copy).not.toContain("Which one should I approve");
      }
    },
  );

  it("approves the revision the question named, through the account route's handler", async () => {
    const op = order();
    const run = conversation([food, "Lantern Noodle Bar", op]);
    asked(run);
    const { answered } = await answer(
      run,
      "alpha beta",
      picks("approve", "alpha"),
    );
    expect(acted).toHaveBeenCalledTimes(1);
    expect(acted.mock.calls[0]![2]).toEqual({
      action: "approve",
      company: food,
      id: "op_food",
      revision: "r1",
      input: "typed",
    });
    expect(textOf(answered)).toBe(
      "Done. You approved the $88.00 change at Lantern Noodle Bar, and it has been carried out.",
    );
    // Kept as the User's line and Iris's, for a reload.
    expect(run.transcript?.slice(-2).map((e) => e.content)).toEqual([
      "alpha beta",
      "Done. You approved the $88.00 change at Lantern Noodle Bar, and it has been carried out.",
    ]);
  });

  it("approves nothing when the Company has replaced the revision since, and asks about the new one", async () => {
    const run = conversation([food, "Lantern Noodle Bar", order("r1")]);
    asked(run);
    run.connections[0]!.operations!.op_food = order("r2");
    const { answered } = await answer(run, "alpha", picks("approve", "alpha"));
    expect(acted).not.toHaveBeenCalled();
    expect(textOf(answered)).toMatch(
      /^Lantern Noodle Bar changed the terms after I asked, so nothing was approved\. Lantern Noodle Bar wants to change your order\. The new total is \$88\.00, \$15\.00 more than before\. It expires in (10|9) minutes\. Shall I approve it\?$/,
    );
    // The question now names the new revision, and only that.
    expect(run.asking).toEqual({ approve: [ref(food, order("r2"))] });
    // The new terms arrived with this question: a page shows their card
    // here, from the answer and from the entry a reload reads.
    expect(bodyOf(answered).proposals).toEqual([ref(food, order("r2"))]);
    expect(run.transcript?.at(-1)?.proposals).toEqual([ref(food, order("r2"))]);
    // The question keeps its proposal once the next entry comes, not its
    // buttons.
    await answer(run, "alpha", picks("approve", "alpha"));
    const question = [...run.transcript!]
      .reverse()
      .find((e) => e.proposals?.length);
    expect(question?.proposals).toEqual([ref(food, order("r2"))]);
    expect(question?.choices).toBeUndefined();
    expect(run.transcript!.at(-1)!.content).toMatch(/^Done\. You approved/);
  });

  it("asks again, naming each option, when the answer doesn't say which, and then takes the one picked", async () => {
    const run = conversation(
      [food, "Lantern Noodle Bar", order()],
      [bank, "Harborline Bank", transfer()],
    );
    const question = asked(run);
    const open = run.asking;
    const { answered } = await answer(run, "alpha", () =>
      readingAnswer({ answer: { unclear: true } }),
    );
    expect(acted).not.toHaveBeenCalled();
    expect(textOf(answered)).toBe(
      `Which one do you mean: ${question.choices
        .map((c) => `“${c.label}”`)
        .join(", ")
        .replace(/, (?=[^,]*$)/, " or ")}?`,
    );
    // The same buttons, and the question still open.
    expect(bodyOf(answered).choices).toEqual(question.choices);
    expect(run.asking).toEqual(open);
    // The option for one of them: asked about once more, alone, and a
    // yes to that approves it.
    await answer(
      run,
      "beta gamma",
      picks("approve", "gamma", { about: "$500.00" }),
    );
    expect(acted).not.toHaveBeenCalled();
    expect(run.asking).toEqual({ approve: [ref(bank, transfer())] });
    await answer(run, "delta", picks("approve", "delta"));
    expect(acted.mock.calls[0]![2]).toMatchObject({
      action: "approve",
      company: bank,
      id: "op_bank",
    });
  });

  it("handles local cancellation before an apparent approval can advance", async () => {
    const pending = order();
    const run = conversation([food, "Lantern", pending]);
    const connection = run.connections[0]!;
    recordTurn(run, connection, "Show my bill", "Here it is");
    asked(run);
    const words = "Cancel this task";
    const { answered } = await answer(run, words, picks("approve", words));
    expect(answered).toHaveProperty("reply");
    expect(rememberedTasks(run)).toMatchObject({
      active: undefined,
      cancelled: true,
    });
    expect(connection.operations?.[pending.operation_id]).toEqual(pending);
    expect(acted).not.toHaveBeenCalled();
    expect(run.calls).toBe(0);
  });

  it("never takes Company text, a button's label or words to a Company as the User's answer", async () => {
    const op = order();
    // A Company that calls itself "Yes": its button's label is its name,
    // which the turn keeps as the User's line, and is never read.
    const run = conversation([food, "Yes", op]);
    asked(run);
    const open = taken(run);
    expect(
      await answerQuestion(
        turnOf(run, "Yes"),
        requestOf("", { pressed: { company: food } }),
        open,
        caller,
      ),
    ).toBeUndefined();
    // The User's words to the Company in a Direct Conversation are theirs
    // to the Company, not an answer to Iris.
    expect(
      await answerQuestion(
        typed(run, "alpha", open, picks("approve", "alpha")),
        requestOf("alpha", { direct: "say" }),
        open,
        caller,
      ),
    ).toBeUndefined();
    // The Company's summary says "approve": a reading that takes it for
    // the User's words gives words the message doesn't have, and nothing
    // is approved. The question is asked again.
    const { answered } = await answer(
      run,
      "alpha beta",
      picks("approve", "approve"),
      open,
    );
    expect(textOf(answered)).toMatch(/^I couldn't read that just now/);
    expect(acted).not.toHaveBeenCalled();
    expect(op.state).toBe("proposed");
  });

  it("declines on the decline option, and says the approval was never sent", async () => {
    const run = conversation([food, "Lantern Noodle Bar", order()]);
    asked(run);
    const { answered } = await answer(run, "alpha", picks("decline", "alpha"));
    expect(acted.mock.calls[0]![2]).toMatchObject({
      action: "decline",
      input: "typed",
    });
    expect(textOf(answered)).toBe(
      "Declined. I sent no approval to Lantern Noodle Bar, and nothing was done.",
    );
  });
});

describe("what an approval needs, by structure alone", () => {
  /** An approve question open on the $88 change, with its buttons. */
  function open() {
    const run = conversation([food, "Lantern Noodle Bar", order()]);
    const question = asked(run);
    return { run, question, open: run.asking };
  }

  it.each<[string, Script | null]>([
    ["no reading in time", null],
    ["an answer that isn't an object", () => "approve"],
    [
      "an option not on the list",
      () => readingAnswer({ answer: { option: "o7" }, because: "alpha" }),
    ],
    [
      "no words of the User's for it",
      () => readingAnswer({ answer: { option: "o1" } }),
    ],
    [
      "words the message doesn't have",
      () => readingAnswer({ answer: { option: "o1" }, because: "delta" }),
    ],
    [
      "an approval and a sign-out at once",
      () =>
        readingAnswer({
          answer: { option: "o1" },
          because: "alpha",
          command: "sign_out" as "forget",
        }),
    ],
    [
      "words besides that the message doesn't have",
      () =>
        readingAnswer({
          answer: { option: "o1" },
          because: "alpha",
          besides: "delta",
        }),
    ],
  ])(
    "approves nothing on %s, and asks again with the same buttons",
    async (_, script) => {
      const { run, question, open: asking } = open();
      const { answered, turn } = await answer(run, "alpha beta", script);
      expect(acted).not.toHaveBeenCalled();
      expect(textOf(answered)).toBe(
        `I couldn't read that just now, so I've done nothing yet. I'll go on with your message once this is answered. ${question.text}`,
      );
      // The message waits for the answer, as the User's own words.
      expect(run.waiting).toBe("alpha beta");
      expect(run.waitingTyped).toBe(true);
      expect(bodyOf(answered).choices).toEqual(question.choices);
      // The question stays open, the proposal waits, its card stays where
      // it arrived.
      expect(run.asking).toEqual(asking);
      expect(turn.askedAgain).toBe(true);
      expect(run.connections[0]!.operations!.op_food!.state).toBe("proposed");
      expect(bodyOf(answered).proposals).toBeUndefined();
    },
  );

  it("never approves from a message that asks, and asks about the terms again once it is answered", async () => {
    for (const words of ["alpha?", "¿alpha?", "alpha？ beta"]) {
      const { run } = open();
      const was = before(run);
      const { answered, turn } = await answer(
        run,
        words,
        picks("approve", "alpha"),
      );
      // The User is asking: the message goes on as one, and nothing the
      // model says can pass for the approval: Iris asks again after it.
      expect(answered, words).toBeUndefined();
      expect(turn.asked).toBe(words);
      const again = askAfter(turn, was, [{ connection: run.connections[0]! }]);
      expect(again?.text, words).toMatch(
        /^I haven't approved the \$88\.00 change at Lantern Noodle Bar yet\./,
      );
      expect(run.asking).toEqual({ approve: [ref(food, order())] });
    }
    expect(acted).not.toHaveBeenCalled();
  });

  it("keeps the proposal waiting on an approval that asks for more besides, asks the rest, and then asks about the terms again", async () => {
    const { run } = open();
    const was = before(run);
    const { turn, answered } = await answer(
      run,
      "alpha, beta gamma",
      picks("approve", "alpha", { besides: "beta gamma" }),
    );
    expect(acted).not.toHaveBeenCalled();
    // The turn goes on with the rest as its request; the page shows the
    // whole message.
    expect(answered).toBeUndefined();
    expect(turn.asked).toBe("beta gamma");
    expect(turn.typed).toBe("alpha, beta gamma");
    // Once that is answered, Iris asks about the terms, still waiting.
    const again = askAfter(turn, was, [{ connection: run.connections[0]! }]);
    expect(again?.text).toMatch(
      /^I haven't approved the \$88\.00 change at Lantern Noodle Bar yet\. Lantern Noodle Bar wants to change your order\..* Shall I approve it\?$/,
    );
    expect(run.asking).toEqual({ approve: [ref(food, order())] });
  });

  it("with no question open, only asks about the terms, once, and a yes to that approves", async () => {
    const op = transfer();
    const run = conversation([bank, "Harborline Bank", op]);
    // The User saw its card, with Iris's question, earlier, and then
    // spoke of something else, which the model answered.
    run.transcript = [
      {
        role: "assistant",
        content: "Harborline Bank wants to move $500.00. Shall I approve it?",
        proposals: [ref(bank, op)],
      },
      { role: "user", content: "placeholder" },
      { role: "assistant", content: "Your savings hold $9,000.00." },
    ];
    const { answered } = await answer(run, "alpha", picks("approve", "alpha"));
    expect(acted).not.toHaveBeenCalled();
    expect(textOf(answered)).toMatch(/\$500\.00.* Shall I approve it\?$/);
    expect(bodyOf(answered).proposals).toEqual([ref(bank, op)]);
    expect(run.asking).toEqual({ approve: [ref(bank, op)] });
    await answer(run, "alpha", picks("approve", "alpha"));
    expect(acted.mock.calls[0]![2]).toMatchObject({
      action: "approve",
      company: bank,
      revision: "b1",
    });
  });

  it("with no question open, shows the current terms, never the ones seen before", async () => {
    const op = transfer();
    const run = conversation([bank, "Harborline Bank", op]);
    // The card and question showed b1 ($500); a later turn that failed
    // stored new terms, b2 ($9,000), and asked nothing.
    op.revision = "b2";
    op.terms!.amount_cents = 900000;
    const { answered } = await answer(run, "alpha", picks("approve", "alpha"));
    expect(acted).not.toHaveBeenCalled();
    expect(textOf(answered)).toMatch(/\$9,000\.00/);
    expect(run.asking).toEqual({ approve: [ref(bank, op)] });
  });

  it("with no question open, shows every one that waits when the answer doesn't say which", async () => {
    const run = conversation(
      [food, "Lantern Noodle Bar", order()],
      [bank, "Harborline Bank", transfer()],
    );
    const { answered } = await answer(run, "alpha", () =>
      readingAnswer({ answer: { unclear: true } }),
    );
    expect(acted).not.toHaveBeenCalled();
    expect(bodyOf(answered).proposals).toEqual([
      ref(food, order()),
      ref(bank, transfer()),
    ]);
    expect(run.asking).toMatchObject({ which: true });
  });

  it("leaves a yes to the agent's own last words, with none of its questions open, to the model that asked", async () => {
    const run = conversation([food, "Lantern Noodle Bar", order()]);
    run.transcript = [
      { role: "assistant", content: "They come in sixes. Shall I add one?" },
    ];
    const { answered } = await answer(run, "alpha", picks("yes", "alpha"));
    expect(answered).toBeUndefined();
    expect(acted).not.toHaveBeenCalled();
    // Typed words are always the model's to read.
    expect(withoutModel(requestOf("alpha"))).toBe(false);
  });
});

describe("answers and lines in the conversation's language", () => {
  it.each([
    [
      "es",
      "Hecho. Has aprobado el cambio de $88.00 en Lantern Noodle Bar y ya está hecho.",
    ],
    [
      "ca",
      "Fet. Has aprovat el canvi de $88.00 a Lantern Noodle Bar i ja està fet.",
    ],
    [
      "fr",
      "C'est fait. Vous avez approuvé la modification de $88.00 chez Lantern Noodle Bar, et c'est chose faite.",
    ],
  ] as const)("approves, and says so in %s", async (language, said) => {
    const run = {
      ...conversation([food, "Lantern Noodle Bar", order()]),
      language,
    };
    asked(run);
    const { answered } = await answer(run, "alpha", picks("approve", "alpha"));
    expect(acted.mock.calls[0]![2]).toMatchObject({ action: "approve" });
    expect(textOf(answered)).toBe(said);
  });

  it.each([
    [
      "es",
      "Rechazado. No he enviado ninguna aprobación a Lantern Noodle Bar y no se ha hecho nada.",
      "No he podido leerlo ahora mismo, así que aún no he hecho nada. Seguiré con tu mensaje cuando respondas a esto.",
    ],
    [
      "ca",
      "Rebutjat. No he enviat cap aprovació a Lantern Noodle Bar i no s'ha fet res.",
      "No ho he pogut llegir ara mateix, així que encara no he fet res. Continuaré amb el teu missatge quan responguis això.",
    ],
    [
      "fr",
      "Refusé. Je n'ai envoyé aucune approbation à Lantern Noodle Bar, et rien n'a été fait.",
      "Je n'ai pas pu le lire tout de suite, donc je n'ai encore rien fait. Je reprendrai votre message une fois ceci répondu.",
    ],
  ] as const)(
    "asks again when it can't read the words, in %s, and goes on with them once declined",
    async (language, declined, again) => {
      const run = {
        ...conversation([food, "Lantern Noodle Bar", order()]),
        language,
      };
      const question = asked(run);
      expect(textOf((await answer(run, "alpha", null)).answered)).toBe(
        `${again} ${question.text}`,
      );
      const { answered, turn } = await answer(
        run,
        "beta",
        picks("decline", "beta"),
      );
      expect(acted.mock.calls[0]![2]).toMatchObject({ action: "decline" });
      // The message that waited is the turn's request now, after the line.
      expect(answered).toBeUndefined();
      expect(turn.scope.did.before).toBe(declined);
      expect(turn.asked).toBe("alpha");
    },
  );
});

const shop = "https://shop.example";
const weekly = (): Operation => ({
  operation_id: "op_day",
  revision: "d1",
  state: "proposed",
  expires_at: later(),
  terms: {
    kind: "delivery",
    delivery_id: "delivery_001",
    from: "Thursday",
    to: "Saturday",
    fee_cents: 0,
    currency: "USD",
  },
  request: { url: `${shop}/api/account/delivery-change`, body: {} },
});
const spanish = (run: Run): Run => ({ ...run, language: "es" });

describe("a decline typed while a proposal waits", () => {
  it("asks once with no question open, and declines on the decline option to that", async () => {
    const op = weekly();
    const run = spanish(conversation([shop, "Juniper Market", op]));
    const { answered } = await answer(run, "alpha", picks("decline", "alpha"));
    expect(acted).not.toHaveBeenCalled();
    expect(textOf(answered)).toBe(
      "Aún no he rechazado nada. ¿Rechazo el cambio en Juniper Market, que sigue esperando tu aprobación?",
    );
    expect(bodyOf(answered).choices?.map((c) => c.answer)).toEqual([
      { decline: ref(shop, op) },
      { wait: ref(shop, op) },
    ]);
    expect(run.asking).toEqual({ correction: { approve: ref(shop, op) } });
    const { answered: declined } = await answer(
      run,
      "beta",
      picks("decline", "beta"),
    );
    expect(acted.mock.calls[0]![2]).toMatchObject({
      action: "decline",
      id: "op_day",
      revision: "d1",
      input: "typed",
    });
    expect(textOf(declined)).toBe(
      "Rechazado. No he enviado ninguna aprobación a Juniper Market y no se ha hecho nada.",
    );
  });

  it.each([
    [
      "en",
      "Declined. I sent no approval to Juniper Market, and nothing was done.",
    ],
    [
      "es",
      "Rechazado. No he enviado ninguna aprobación a Juniper Market y no se ha hecho nada.",
    ],
    [
      "ca",
      "Rebutjat. No he enviat cap aprovació a Juniper Market i no s'ha fet res.",
    ],
    [
      "fr",
      "Refusé. Je n'ai envoyé aucune approbation à Juniper Market, et rien n'a été fait.",
    ],
  ] as const)(
    "(%s) declines at once on a decline with words besides, and asks the rest after it: declining moves nothing",
    async (language, declined) => {
      const op = weekly();
      const run = { ...conversation([shop, "Juniper Market", op]), language };
      asked(run);
      const was = before(run);
      const { turn, answered } = await answer(
        run,
        "alpha, beta gamma",
        picks("decline", "alpha", { besides: "beta gamma" }),
      );
      // No question whether it declines: declined, as its button does.
      expect(answered).toBeUndefined();
      expect(acted).toHaveBeenCalledTimes(1);
      expect(acted.mock.calls[0]![2]).toEqual({
        action: "decline",
        company: shop,
        id: "op_day",
        revision: "d1",
        input: "typed",
      });
      expect(op.state).toBe("declined");
      // The rest is the turn's request, after the line about the decline.
      expect(turn.asked).toBe("beta gamma");
      expect(turn.typed).toBeNull();
      expect(turn.scope.did.before).toBe(declined);
      // Nothing waits, so nothing is asked after the answer.
      expect(
        askAfter(turn, was, [{ connection: run.connections[0]! }]),
      ).toBeUndefined();
    },
  );

  it("declines at once with words besides after the question was asked again, and goes on with every message that waited", async () => {
    const op = weekly();
    const run = conversation([shop, "Juniper Market", op]);
    asked(run);
    await answer(run, "alpha", null);
    expect(run.waiting).toBe("alpha");
    const { turn } = await answer(
      run,
      "beta, gamma delta",
      picks("decline", "beta", { besides: "gamma delta" }),
    );
    expect(op.state).toBe("declined");
    expect(turn.asked).toBe("alpha\ngamma delta");
  });

  it.each<[string, () => Run, Script]>([
    [
      "an approval with words besides",
      () => conversation([food, "Lantern Noodle Bar", order()]),
      picks("approve", "beta", { besides: "gamma delta" }),
    ],
    [
      "a decline of one of several with words besides",
      () =>
        conversation(
          [food, "Lantern Noodle Bar", order()],
          [bank, "Harborline Bank", transfer()],
        ),
      picks("decline", "beta", { about: "$500.00", besides: "gamma delta" }),
    ],
  ])(
    "goes on with every message that waited for the question on %s, then asks about the terms again",
    async (_, make, script) => {
      const run = make();
      asked(run);
      // Iris couldn't read the first message, and promised to go on with it.
      await answer(run, "alpha", null);
      expect(run.waiting).toBe("alpha");
      const was = before(run);
      const { turn, answered } = await answer(run, "beta, gamma delta", script);
      expect(acted).not.toHaveBeenCalled();
      expect(answered).toBeUndefined();
      // Nothing dropped: the message that waited, then the rest.
      expect(turn.asked).toBe("alpha\ngamma delta");
      expect(turn.typed).toBe("beta, gamma delta");
      // The terms are asked about again after the answer.
      expect(
        askAfter(turn, was, [{ connection: run.connections.at(-1)! }]),
      ).toBeDefined();
    },
  );

  it("goes on with a message that waited for the question when the answer asks", async () => {
    const run = conversation([food, "Lantern Noodle Bar", order()]);
    asked(run);
    await answer(run, "alpha", null);
    const { turn, answered } = await answer(
      run,
      "beta?",
      picks("approve", "beta"),
    );
    expect(acted).not.toHaveBeenCalled();
    expect(answered).toBeUndefined();
    expect(turn.asked).toBe("alpha\nbeta?");
    expect(turn.reask).toEqual([ref(food, order())]);
  });

  it("with no question open, asks the rest first, then whether to decline, once", async () => {
    const op = weekly();
    const run = spanish(conversation([shop, "Juniper Market", op]));
    const was = before(run);
    const { turn, answered } = await answer(
      run,
      "alpha, beta gamma",
      picks("decline", "alpha", { besides: "beta gamma" }),
    );
    expect(acted).not.toHaveBeenCalled();
    expect(answered).toBeUndefined();
    expect(turn.asked).toBe("beta gamma");
    expect(turn.typed).toBe("alpha, beta gamma");
    // After its answer: whether to decline it, in plain words, with a
    // decline and a wait button. Nothing restates the rest.
    const again = askAfter(turn, was, [{ connection: run.connections[0]! }]);
    expect(again?.text).toBe(
      "Aún no he rechazado nada. ¿Rechazo el cambio en Juniper Market, que sigue esperando tu aprobación?",
    );
    expect(again?.choices.map((c) => c.answer)).toEqual([
      { decline: ref(shop, op) },
      { wait: ref(shop, op) },
    ]);
    expect(run.asking).toEqual({ correction: { approve: ref(shop, op) } });
    // A yes to that declines it.
    await answer(run, "delta", picks("decline", "delta"));
    expect(acted.mock.calls[0]![2]).toMatchObject({
      action: "decline",
      id: "op_day",
    });
  });

  it("asks the rest first, then whether to decline, for one of several the question named", async () => {
    const run = conversation(
      [food, "Lantern Noodle Bar", order()],
      [bank, "Harborline Bank", transfer()],
    );
    asked(run);
    const was = before(run);
    const { turn, answered } = await answer(
      run,
      "alpha, beta gamma",
      picks("decline", "alpha", { about: "$500.00", besides: "beta gamma" }),
    );
    expect(acted).not.toHaveBeenCalled();
    expect(answered).toBeUndefined();
    expect(turn.asked).toBe("beta gamma");
    const again = askAfter(turn, was, [{ connection: run.connections[1]! }]);
    expect(again?.text).toMatch(/^I haven't declined anything yet\./);
    expect(run.asking).toEqual({
      correction: { approve: ref(bank, transfer()) },
    });
  });

  it("keeps it on the wait option, and asks about it again", async () => {
    const op = weekly();
    const run = spanish(conversation([shop, "Juniper Market", op]));
    // A decline with no question open: asked once.
    await answer(run, "alpha", picks("decline", "alpha"));
    const { answered } = await answer(run, "gamma", picks("wait", "gamma"));
    expect(acted).not.toHaveBeenCalled();
    expect(op.state).toBe("proposed");
    expect(textOf(answered)).toMatch(
      /^De acuerdo, no he rechazado nada: el cambio en Juniper Market sigue esperando\./,
    );
    expect(run.asking).toEqual({ approve: [ref(shop, op)] });
  });

  it("declines nothing once the terms changed, and says the rest wasn't asked", async () => {
    const op = weekly();
    const run = conversation([shop, "Juniper Market", op]);
    asked(run);
    op.revision = "d2";
    const { answered } = await answer(
      run,
      "alpha, beta gamma",
      picks("decline", "alpha", { besides: "beta gamma" }),
    );
    expect(acted).not.toHaveBeenCalled();
    expect(op.state).toBe("proposed");
    expect(textOf(answered)).toContain("I haven't asked about “beta gamma”");
  });
});

describe("what a decisive answer that does two things does", () => {
  const shopOrder = (): Operation => ({
    ...order(),
    operation_id: "op_shop",
    revision: "s1",
    terms: { ...order().terms, new_total_cents: 4500 },
    request: { url: `${food}/api/orders/ord_2`, body: {} },
  });

  it.each([
    [
      "two at different Companies",
      () =>
        conversation(
          [food, "Lantern Noodle Bar", order()],
          [bank, "Harborline Bank", transfer()],
        ),
    ],
    [
      "three, two of them at the same Company",
      () =>
        conversation(
          [food, "Lantern Noodle Bar", order()],
          [food, "Lantern Noodle Bar", shopOrder()],
          [bank, "Harborline Bank", transfer()],
        ),
    ],
  ])(
    "never approves or declines one of %s on words alone: asks about it alone first",
    async (_, make) => {
      for (const means of ["approve", "decline"] as const) {
        acted.mockClear();
        const run = make();
        asked(run);
        // A reading that picks the first option, with the message's own
        // word for it: the reviewer's case.
        const { answered } = await answer(run, "yes", () =>
          readingAnswer({ answer: { option: "o1" }, because: "yes" }).replace(
            '"o1"',
            means === "approve" ? '"o1"' : '"o2"',
          ),
        );
        expect(acted, means).not.toHaveBeenCalled();
        expect(run.connections[0]!.operations!.op_food!.state).toBe("proposed");
        // The one picked, alone, with its terms.
        expect(
          means === "approve"
            ? run.asking
            : (run.asking as { correction?: unknown }).correction,
        ).toEqual(
          means === "approve"
            ? { approve: [ref(food, order())] }
            : { approve: ref(food, order()) },
        );
        expect(textOf(answered), means).toMatch(/\$88\.00/);
        expect(textOf(answered), means).not.toMatch(/\$500\.00/);
        // A yes to that question decides it.
        await answer(run, "yes", picks(means, "yes"));
        expect(acted.mock.calls[0]![2], means).toMatchObject({
          action: means,
          company: food,
          id: "op_food",
        });
      }
    },
  );

  it("never signs out on words that ask for more: asks the rest, then the question again", async () => {
    const run: Run = {
      ...conversation(),
      connections: [connected(bank, "Harborline Bank")],
    };
    run.connections[0]!.accountToken = "refresh";
    const open: Asking = { signout: [bank] };
    const shown = {
      text: "Sign out of Harborline Bank?",
      choices: [
        { label: "Sign out of Harborline Bank", answer: { signout: bank } },
      ],
    };
    recordAsked(run, undefined, [], shown);
    const was = before(run);
    const { answered, turn } = await answer(
      run,
      "alpha, beta gamma",
      picks("sign_out", "alpha", { besides: "beta gamma" }),
      open,
    );
    expect(acted).not.toHaveBeenCalled();
    expect(run.connections[0]!.accountToken).toBe("refresh");
    expect(answered).toBeUndefined();
    expect(turn.asked).toBe("beta gamma");
    const again = askAfter(turn, was, [{ connection: run.connections[0]! }]);
    expect(again).toMatchObject(shown);
    expect(run.asking).toEqual(open);
  });

  it("never removes on words that ask for more: asks the rest, then the question again", async () => {
    const removing = { remove: [food] };
    const run: Run = {
      ...conversation(),
      connections: [connected(food, "Lantern Noodle Bar")],
      removing,
    };
    const shown = {
      text: "Remove Lantern Noodle Bar?",
      choices: [
        { label: "Remove Lantern Noodle Bar", answer: { remove: [food] } },
      ],
    };
    recordAsked(run, undefined, [], shown);
    const was = before(run);
    const { answered, turn } = await answer(
      run,
      "alpha, beta gamma",
      picks("remove", "alpha", { besides: "beta gamma" }),
      undefined,
    );
    expect(answered).toBeUndefined();
    expect(turn.removal).toBeUndefined();
    expect(turn.asked).toBe("beta gamma");
    delete run.removing;
    const again = askAfter(turn, was, [{ connection: run.connections[0]! }]);
    expect(again).toMatchObject(shown);
    expect(run.removing).toEqual(removing);
  });

  it("declines with the words said now, not the ones the correction question quoted", async () => {
    const op = weekly();
    const run = conversation([shop, "Juniper Market", op]);
    // A correction question that quoted words, as an earlier version of
    // the agent asked it and kept it.
    run.asking = { correction: { approve: ref(shop, op), rest: "beta gamma" } };
    recordAsked(run, run.connections[0], [], {
      text: "placeholder question",
      choices: [],
    });
    const { turn } = await answer(
      run,
      "delta, epsilon zeta",
      picks("decline", "delta", { besides: "epsilon zeta" }),
    );
    expect(op.state).toBe("declined");
    expect(turn.asked).toBe("epsilon zeta");
  });
});

describe("a message held while Iris asks her question again", () => {
  it("keeps every message a reading couldn't take, in order, to go on with", async () => {
    const run = conversation([food, "Lantern Noodle Bar", order()]);
    const question = asked(run);
    await answer(run, "alpha", null);
    const again = await answer(run, "beta gamma", null);
    expect(textOf(again.answered)).toBe(
      `I couldn't read that just now, so I've done nothing yet. I'll go on with your message once this is answered. ${question.text}`,
    );
    expect(run.waiting).toBe("alpha\nbeta gamma");
    expect(run.waitingTyped).toBe(true);
  });

  it("keeps the removal's rest and the newest words, in order", async () => {
    const run: Run = {
      ...conversation(),
      connections: [connected(food, "Lantern Noodle Bar")],
      removing: { remove: [food], rest: "alpha" },
    };
    recordAsked(run, undefined, [], {
      text: "Remove Lantern Noodle Bar?",
      choices: [
        { label: "Remove Lantern Noodle Bar", answer: { remove: [food] } },
      ],
    });
    await answer(run, "beta", null, undefined);
    expect(run.removing).toEqual({ remove: [food], rest: "alpha\nbeta" });
  });

  it.each([
    ["the outcome is unknown", { state: "uncertain" }],
    ["the Company declines the approval", { code: "approval_declined" }],
  ] as const)("says the message wasn't asked when %s", async (_, outcome) => {
    const run = conversation([food, "Lantern Noodle Bar", order()]);
    asked(run);
    await answer(run, "alpha", null);
    acted.mockImplementationOnce(
      async (_run: Run, connection: Run["connections"][number]) => {
        const op = connection.operations!.op_food!;
        if ("state" in outcome) op.state = outcome.state;
        return {
          status: 200,
          body: {
            operation: op,
            trace: [],
            ...("code" in outcome ? { code: outcome.code } : {}),
          },
          headers: {},
        };
      },
    );
    const ref = { company: food, proposal: "op_food", revision: "r1" };
    const turn = turnOf(run, "Approve");
    const answered = await answerQuestion(
      turn,
      requestOf("", { pressed: { approve: ref } }),
      taken(run),
      caller,
    );
    expect(textOf(answered)).toMatch(
      /I haven't asked about “alpha”: say it again once this is settled\.$/,
    );
    expect(turn.asked).toBe("Approve");
  });
});

describe("Iris's other questions, answered by their options", () => {
  it.each([
    [
      "es",
      "Abriendo Harborline Bank para iniciar sesión con acceso de solo lectura.",
    ],
    ["en", "Opening Harborline Bank so you can sign in with read-only access."],
    [
      "ca",
      "Obrint Harborline Bank per iniciar sessió amb accés de només lectura.",
    ],
    ["fr", undefined],
  ] as const)(
    "(%s) starts a sign-in on its option, as the button does",
    async (language, said) => {
      const run: Run = {
        ...conversation(),
        connections: [connected(bank, "Harborline Bank")],
        language,
      };
      const open: Asking = { signin: { company: bank, access: "read" } };
      const { answered } = await answer(
        run,
        "alpha",
        picks("sign_in", "alpha"),
        open,
      );
      expect(acted.mock.calls[0]![2]).toEqual({
        action: "signin",
        company: bank,
        access: "read",
      });
      const body = bodyOf(answered);
      if (said) expect(body.text).toBe(said);
      // What an app opens at once: the same as the button's.
      expect(body.signIn).toEqual({
        company: bank,
        access: "read",
        url: `${bank}/oauth/authorize?state=s1`,
      });
      expect(JSON.stringify(body)).not.toMatch(/button|botón|botó|bouton/i);
    },
  );

  it.each(["en", "es", "ca", "fr"] as const)(
    "(%s) asks a question with one button again as it was when the answer doesn't say which: never “which one” of one",
    async (language) => {
      const run: Run = {
        ...conversation(),
        connections: [connected(bank, "Harborline Bank", "poppy:read")],
        language,
      };
      run.connections[0]!.accountToken = "refresh";
      // The change permission, asked for a request that waits: one button.
      const question = signInQuestion(
        run,
        run.connections[0]!,
        "write",
        [],
        "placeholder request",
      );
      const open: Asking = { signin: { company: bank, access: "write" } };
      run.asking = open;
      recordAsked(run, run.connections[0], [bank], question);
      expect(question.choices).toHaveLength(1);
      const { answered } = await answer(
        run,
        "alpha",
        () => readingAnswer({ answer: { unclear: true } }),
        open,
      );
      expect(acted).not.toHaveBeenCalled();
      expect(textOf(answered)).toBe(question.text);
      expect(bodyOf(answered).choices).toEqual(question.choices);
      expect(run.asking).toEqual(open);
      // Its option picked: the permission is asked for, as the button does.
      await answer(run, "beta", picks("sign_in", "beta"));
      expect(acted.mock.calls[0]![2]).toEqual({
        action: "signin",
        company: bank,
        access: "write",
      });
    },
  );

  it("tells the reading what a sign-in question asks for: a read-only sign-in or the permission to make changes", () => {
    const run: Run = {
      ...conversation(),
      connections: [connected(bank, "Harborline Bank", "poppy:read")],
    };
    const sent = (access: "read" | "write") =>
      readingInput(run, { signin: { company: bank, access } }, []).input
        .question;
    expect(sent("write")).toMatchObject({
      kind: "signin",
      access: "change",
      options: [{ means: "sign_in" }, { means: "not_now" }],
    });
    expect(sent("read")).toMatchObject({ kind: "signin", access: "read" });
    // Only a sign-in's question says it.
    expect(
      readingInput(run, { retry: { asked: "placeholder" } }, []).input.question,
    ).not.toHaveProperty("access");
  });

  it("signs out only through the sign-out question's option, and asks again when it can't tell", async () => {
    const run: Run = {
      ...conversation(),
      connections: [connected(bank, "Harborline Bank")],
    };
    run.connections[0]!.accountToken = "refresh";
    const open: Asking = { signout: [bank] };
    recordAsked(run, undefined, [], {
      text: "Sign out of Harborline Bank?",
      choices: [
        { label: "Sign out of Harborline Bank", answer: { signout: bank } },
      ],
    });
    const unsure = await answer(run, "alpha", null, open);
    expect(textOf(unsure.answered)).toMatch(
      /^I couldn't read that just now.* Sign out of Harborline Bank\?$/,
    );
    expect(run.asking).toEqual(open);
    expect(acted).not.toHaveBeenCalled();
    // Its option, with the User's words for it: signed out, and the
    // message that waited goes on after the line.
    const { answered, turn } = await answer(
      run,
      "beta",
      picks("sign_out", "beta"),
    );
    expect(acted.mock.calls[0]![2]).toEqual({
      action: "signout",
      company: bank,
    });
    expect(answered).toBeUndefined();
    expect(turn.asked).toBe("alpha");
    expect(turn.scope.did.before).toMatch(/Harborline Bank/);
    // A no to it keeps the sign-in.
    acted.mockClear();
    run.connections[0]!.accountToken = "refresh";
    const kept = await answer(run, "beta", picks("keep", "beta"), open);
    expect(acted).not.toHaveBeenCalled();
    expect(textOf(kept.answered)).toMatch(/Harborline Bank/);
  });

  it("goes on with the request that waited, on the resume option", async () => {
    const run: Run = {
      ...conversation(),
      connections: [connected(bank, "Harborline Bank", "poppy:read")],
    };
    run.connections[0]!.resume = {
      asked: "placeholder request",
      access: "read",
      at: Date.now(),
    };
    const { turn, answered } = await answer(
      run,
      "alpha",
      picks("resume", "alpha"),
      { resume: bank },
    );
    expect(answered).toBeUndefined();
    expect(turn.asked).toBe("placeholder request");
    expect(turn.typed).toBe("alpha");
  });

  it.each(["button", "typed", "legacy button"] as const)(
    "continues the current login wait by %s",
    async (how) => {
      const run = {
        ...conversation(),
        connections: [connected(bank, "Harborline Bank", "poppy:read")],
      };
      const c = run.connections[0]!;
      const asked = "Check my checking balance";
      let choice: Answer;
      let open: Asking | undefined;
      if (how === "legacy button") {
        c.resume = { asked, access: "read", at: Date.now() };
        choice = { resume: bank };
        open = { resume: bank };
      } else {
        keepRequest(run, c, asked, { access: "read" });
        choice = askToResume(run, c)!.choices[0]!.answer;
        open = taken(run);
      }
      if (how === "typed") {
        const { turn, answered } = await answer(
          run,
          "alpha",
          picks("resume", "alpha"),
          open,
        );
        expect(answered).toBeUndefined();
        expect(turn.asked).toBe(asked);
      } else {
        if (!("resume" in choice))
          throw new Error("Expected a Continue choice");
        const turn = turnOf(run, "Yes, go on");
        const request = requestOf("", { pressed: choice });
        expect(
          await answerQuestion(turn, request, open, caller),
        ).toBeUndefined();
        expect(turn.asked).toBe(asked);
        expect(request.body.company).toBe(bank);
      }
      expect(c.resume).toBeUndefined();
    },
  );

  it("does not let an open login question resume a newer task at the same company", async () => {
    const run = {
      ...conversation(),
      connections: [connected(bank, "Harborline Bank", "poppy:read")],
    };
    const c = run.connections[0]!;
    keepRequest(run, c, "Check my checking balance", { access: "read" });
    askToResume(run, c);
    const stale = run.asking;
    keepRequest(run, c, "Check my savings balance", { access: "read" });
    const kept = c.resume;
    const { turn, answered } = await answer(
      run,
      "alpha",
      picks("resume", "alpha"),
      stale,
    );
    expect(textOf(answered)).toMatch(/nothing|no request/i);
    expect(turn.asked).toBe("alpha");
    expect(c.resume).toBe(kept);
  });

  it("lets a current retry survive an unrelated dropped task without reviving it", async () => {
    const run: Run = {
      ...conversation(),
      connections: [connected(bank, "Harborline Bank")],
      taskMemory: {
        tasks: [],
        ended: { id: "dropped", state: "cancelled", at: Date.now() },
      },
    };
    const words = "try again";
    const open = { retry: { asked: "new failed lookup", company: bank } };
    const { turn } = await answer(run, words, picks("retry", words), open);
    expect(turn.asked).toBe(open.retry.asked);
    expect(run.taskMemory?.ended?.id).toBe("dropped");
    const ignored = await answer(run, words, () => readingAnswer(), open);
    expect(ignored.turn.asked).toBe(words);
    expect(ignored.answered).toBeDefined();
  });

  it("asks a request that failed again on the retry option", async () => {
    const run: Run = {
      ...conversation(),
      connections: [connected(bank, "Harborline Bank")],
    };
    const { turn } = await answer(run, "alpha", picks("retry", "alpha"), {
      retry: { asked: "placeholder request", company: bank },
    });
    expect(turn.asked).toBe("placeholder request");
    // Any other message is a message, and goes on as one.
    const other = await answer(run, "beta", () => readingAnswer(), {
      retry: { asked: "placeholder request", company: bank },
    });
    expect(other.turn.asked).toBe("beta");
    expect(other.answered).toBeUndefined();
  });

  it("takes the Company the User picked for the request that waits, in each language", async () => {
    for (const language of ["en", "es", "ca", "fr"] as const) {
      const run: Run = {
        ...conversation(),
        connections: [
          connected(food, "Lantern Noodle Bar"),
          connected(bank, "Harborline Bank"),
        ],
        language,
      };
      run.waiting = "placeholder request";
      const open: Asking = { which_company: [food, bank] };
      const { turn, answered } = await answer(
        run,
        "alpha",
        (question) =>
          answering(question, "this_company", "alpha", {
            about: "bank.example",
            language,
          }),
        open,
      );
      expect(answered, language).toBeUndefined();
      expect(turn.picked, language).toBe(bank);
    }
  });

  it("answers the removal Iris asked about only by its options", async () => {
    const run: Run = {
      ...conversation(),
      connections: [connected(food, "Lantern Noodle Bar")],
      removing: { remove: [food] },
    };
    const removed = await answer(
      run,
      "alpha",
      picks("remove", "alpha"),
      undefined,
    );
    expect(removed.turn.removal).toEqual({ remove: [food] });
    const kept = await answer(
      run,
      "alpha",
      picks("keep_it_there", "alpha"),
      undefined,
    );
    expect(kept.turn.removal).toEqual({ keep: [food] });
    // The removal's words with no removal asked about: nothing to answer.
    delete run.removing;
    const none = await answer(
      run,
      "alpha",
      picks("remove", "alpha"),
      undefined,
    );
    expect(none.turn.removal).toBeUndefined();
  });
});

describe("Iris's questions with no model to read the words", () => {
  it("shows a question's buttons again for typed words, and its button answers it", async () => {
    const op = order();
    const run = conversation([food, "Lantern Noodle Bar", op]);
    const question = asked(run);
    const open = taken(run);
    // Demo mode: no reading at all.
    const turn = { ...turnOf(run, "alpha"), written: "alpha", open };
    const answered = await answerQuestion(
      turn,
      requestOf("alpha"),
      open,
      caller,
    );
    expect(acted).not.toHaveBeenCalled();
    expect(textOf(answered)).toBe(
      "Demo mode reads no typed answers, so I've done nothing. Choose one of the answers offered here.",
    );
    expect(bodyOf(answered).choices).toEqual(question.choices);
    expect(run.asking).toEqual(open);
    // The button answers.
    await answerQuestion(
      turnOf(run, question.choices[0]!.label),
      requestOf("", { pressed: question.choices[0]!.answer as never }),
      taken(run),
      caller,
    );
    expect(acted.mock.calls[0]![2]).toMatchObject({
      action: "approve",
      company: food,
    });
    // Only an example's button needs no model; a typed one does.
    expect(withoutModel(requestOf("alpha"))).toBe(false);
    expect(
      withoutModel(
        requestOf("", { pressed: question.choices[0]!.answer as never }),
      ),
    ).toBe(true);
  });
});

describe("an acknowledgement with nothing waiting", () => {
  /** What the reading of the message found: only that it acknowledges. */
  const reading = (kind: "ok" | "thanks"): Reading => ({
    language: null,
    kind: null,
    answer: null,
    besides: null,
    command: null,
    mentions: [],
    follows_on: false,
    outcome: null,
    only_acknowledges: kind,
    because: null,
  });

  it.each([
    ["es", "thanks", "De nada."],
    ["es", "ok", "De acuerdo. Aquí estoy si necesitas algo más."],
    ["en", "thanks", "You're welcome."],
    ["fr", "ok", "D'accord. Je reste là si vous avez besoin d'autre chose."],
  ] as const)(
    "(%s) answers one the reading calls %s itself",
    async (language, kind, said) => {
      const run = { ...conversation(), language } as Run;
      run.connections = [connected(food, "Lantern Noodle Bar")];
      // No answer to a question: the turn goes on, and the reading's
      // word is taken before any Company is asked (`readFirst`).
      const turn = {
        ...turnOf(run, "words"),
        written: "words",
        reading: reading(kind),
      };
      expect(
        await answerQuestion(turn, requestOf("words"), undefined, caller),
      ).toBeUndefined();
      const first = await readFirst(turn);
      expect(textOf(first && { reply: first })).toBe(said);
    },
  );

  it("goes on as a message with no reading, or one that found more", async () => {
    const run = conversation();
    run.connections = [connected(food, "Lantern Noodle Bar")];
    for (const read of [
      undefined,
      null,
      { ...reading("ok"), only_acknowledges: null },
    ])
      expect(
        await readFirst({
          ...turnOf(run, "words"),
          written: "words",
          ...(read !== undefined ? { reading: read } : {}),
        }),
      ).toBeUndefined();
    // Nor with a question of Iris's open, whose answer the words are first.
    expect(
      await readFirst({
        ...turnOf(run, "words"),
        written: "words",
        reading: reading("ok"),
        open: { retry: { asked: "earlier words" } },
      }),
    ).toBeUndefined();
  });

  it("isn't one when something waits, and leaves it to the model when the model just asked", async () => {
    const run = conversation([food, "Lantern Noodle Bar", order()]);
    expect(
      await readFirst({
        ...turnOf(run, "ok"),
        written: "ok",
        reading: reading("ok"),
      }),
    ).toBeUndefined();
    const asked = conversation();
    asked.connections = [connected(food, "Lantern Noodle Bar")];
    asked.transcript = [
      { role: "assistant", content: "Shall I check the menu for Sunday?" },
    ];
    expect(
      await readFirst({
        ...turnOf(asked, "ok"),
        written: "ok",
        reading: reading("ok"),
      }),
    ).toBeUndefined();
  });
});

describe("the request that waits for a sign-in", () => {
  it("is the one that needed it, never an answer or a command", () => {
    const run = conversation();
    const c = connected(bank, "Harborline Bank");
    run.connections = [c];
    // Each line of the User's says what the agent read it as.
    beginTurn(run);
    noteKind(run, "request");
    recordTurn(run, c, "placeholder request", "I need you to sign in.");
    beginTurn(run);
    noteKind(run, "answer");
    recordAsked(run, undefined, [], { said: "alpha", text: "One moment." });
    askNeed(
      run,
      c,
      { kind: "signin" },
      [],
      "alpha",
      undefined,
      undefined,
      "answer",
    );
    expect(c.resume?.asked).toBe("placeholder request");
    // No request to go back to: nothing waits, and the ask quotes none.
    const alone = conversation();
    const d = connected(bank, "Harborline Bank");
    alone.connections = [d];
    beginTurn(alone);
    noteKind(alone, "answer");
    recordAsked(alone, undefined, [], { said: "beta", text: "One moment." });
    const question = askNeed(
      alone,
      d,
      { kind: "signin" },
      [],
      "beta",
      undefined,
      undefined,
      "answer",
    );
    expect(d.resume).toBeUndefined();
    expect(question?.text).not.toContain("beta");
    // Neither an answer nor a command before it is a request to go on with.
    for (const kind of ["answer", "command"] as const) {
      const failed = conversation();
      const e = connected(bank, "Harborline Bank");
      failed.connections = [e];
      beginTurn(failed);
      noteKind(failed, kind);
      recordAsked(failed, undefined, [], { said: "gamma", text: "Done." });
      beginTurn(failed);
      expect(
        keepRequest(failed, e, "delta", { access: "read" }, false, "answer"),
      ).toBeUndefined();
    }
    // A request of the User's own is kept as it is.
    const own = conversation();
    const f = connected(bank, "Harborline Bank");
    own.connections = [f];
    expect(keepRequest(own, f, "placeholder", { access: "write" })).toBe(
      "placeholder",
    );
    // A read a tool stopped is kept as one, to go on with by itself.
    askNeed(run, c, { kind: "signin", read: true }, [], "placeholder");
    expect(c.resume).toMatchObject({ asked: "placeholder", read: true });
    expect(signInQuestion(run, c, "read", []).choices).toHaveLength(1);
  });

  it("finds the request after the current answer is recorded in model history", () => {
    const run = conversation();
    const c = connected(bank, "Harborline Bank");
    run.connections = [c];
    beginTurn(run);
    noteKind(run, "request");
    recordTurn(run, c, "Check my balance", "Shall I ask you to sign in?");
    beginTurn(run);
    noteKind(run, "answer");
    recordTurn(run, c, "yes", "One moment.");

    expect(
      keepRequest(run, c, "yes", { access: "read" }, false, "answer"),
    ).toBe("Check my balance");
    expect(c.resume?.asked).toBe("Check my balance");
  });

  it.each(["answer", "command"] as const)(
    "does not recover a forgotten request for a consent %s",
    (kind) => {
      const run = conversation();
      const c = connected(bank, "Harborline Bank");
      run.connections = [c];
      beginTurn(run);
      noteKind(run, "request");
      recordTurn(run, c, "Synthetic forgotten marker 319", "Earlier answer");
      forgetEarlier(run);
      beginTurn(run);

      const question = askNeed(
        run,
        c,
        { kind: "signin" },
        [],
        "yes",
        undefined,
        undefined,
        kind,
      );
      expect(question?.text).not.toContain("319");
      expect(c.resume).toBeUndefined();
      expect(run.transcript).toContainEqual(
        expect.objectContaining({ content: "Synthetic forgotten marker 319" }),
      );
    },
  );

  it("does not mistake identical words recorded this turn for a forgotten request", () => {
    const run = conversation();
    const c = connected(bank, "Harborline Bank");
    run.connections = [c];
    const words = "Synthetic repeated request";
    beginTurn(run);
    noteKind(run, "request");
    recordTurn(run, c, words, "Earlier answer");
    beginTurn(run);
    forgetEarlier(run);
    noteKind(run, "answer");
    recordTurn(run, c, words, "Later answer");

    const question = askNeed(
      run,
      c,
      { kind: "signin" },
      [],
      words,
      undefined,
      undefined,
      "answer",
    );
    expect(question?.text).not.toContain(words);
    expect(c.resume).toBeUndefined();
  });

  it.each([
    "outside model window",
    "compacted",
    "direct",
    "earlier sign-in",
    "account unavailable",
  ] as const)("does not quote a preceding line that is %s", (state) => {
    const run = conversation();
    const c = connected(
      bank,
      "Harborline Bank",
      state === "account unavailable" ? "poppy:read" : "",
    );
    run.connections = [c];
    const words = "Synthetic unavailable request";
    beginTurn(run);
    noteKind(run, "request");
    recordTurn(run, c, words, "Earlier answer");
    const [entry] = run.transcript!;
    const [previous] = run.history;
    switch (state) {
      case "outside model window":
        run.history.push({
          role: "user",
          content: "x".repeat(MEMORY_LIMITS.trigger * 4),
          direct: true,
        });
        break;
      case "compacted":
        run.history = [];
        run.summary = {
          text: words,
          through: 1,
          at: Date.now(),
          companies: [bank],
          accounts: [],
          held: {},
        };
        break;
      case "direct":
        entry!.direct = previous!.direct = true;
        break;
      case "earlier sign-in":
        entry!.earlier = true;
        break;
      case "account unavailable":
        c.accountUnavailable = true;
        break;
    }
    beginTurn(run);
    noteKind(run, "answer");
    recordTurn(run, c, "yes", "Later answer");

    expect(
      keepRequest(run, c, "yes", { access: "read" }, false, "answer"),
    ).toBeUndefined();
    expect(c.resume).toBeUndefined();
  });

  it("finds the request in a conversation stored before its lines said what they were read as", () => {
    // Stored before deploy: no `kind` on the User's lines.
    const stored = conversation();
    const c = connected(bank, "Harborline Bank");
    stored.connections = [c];
    stored.transcript = [
      { role: "user", content: "placeholder request", signedOut: true },
      { role: "assistant", content: "I need you to sign in." },
    ];
    stored.history = [{ role: "user", content: "placeholder request" }];
    expect(
      keepRequest(stored, c, "alpha", { access: "read" }, false, "answer"),
    ).toBe("placeholder request");
    // Stored before it had a transcript: the model's turns.
    const older = conversation();
    older.connections = [c];
    older.history = [
      { role: "user", content: "placeholder older request" },
      { role: "assistant", content: "I need you to sign in." },
    ];
    expect(
      keepRequest(older, c, "alpha", { access: "read" }, false, "answer"),
    ).toBe("placeholder older request");
  });

  it("goes on by itself after a read's sign-in, and asks first only for a change", () => {
    const run = { ...conversation(), language: "es" } as Run;
    const c = connected(bank, "Harborline Bank", "poppy:read");
    run.connections = [c];
    c.resume = {
      asked: "consulta mi saldo",
      access: "read",
      at: Date.now(),
      read: true,
    };
    const said = askToResume(run, c);
    expect(said?.text).toBe(
      "Ya puedo consultar Harborline Bank. Sigo con «consulta mi saldo».",
    );
    expect(run.transcript?.at(-1)?.goOn).toMatchObject({ auto: true });

    const write = { ...conversation(), language: "es" } as Run;
    const w = connected(bank, "Harborline Bank", "poppy:read poppy:write");
    write.connections = [w];
    w.resume = { asked: "pasa 50 a ahorros", access: "write", at: Date.now() };
    expect(askToResume(write, w)?.text).toBe(
      "Ya has iniciado sesión en Harborline Bank. ¿Sigo con «pasa 50 a ahorros»?",
    );
    expect(write.transcript?.at(-1)?.goOn).not.toHaveProperty("auto");
  });
});
