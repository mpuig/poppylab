/**
 * The User's answer to Iris's question about a proposal, read by Iris's
 * code and bound to what the question named. The account route's own
 * handler (`actOn`) is replaced: these tests say what reaches it and
 * when nothing does. `conversational.test.ts` in the playground runs the
 * same against the lab's real Companies.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
const acted = vi.hoisted(() => vi.fn());
vi.mock("./account", () => ({ actOn: acted }));
vi.mock("./deployment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./deployment")>()),
  isAccountCompany: () => true,
}));
import { answerQuestion, readFirst, withoutModel } from "./chat-answers";
import {
  askNeed,
  askToResume,
  keepRequest,
  type Asking,
} from "./chat-questions";
import type { ChatRequest } from "./chat-body";
import type { HeldTurn } from "./chat-turn";
import type { Reading } from "./message-reading";
import type { Answer } from "./company-commands";
import { connected } from "./company-fixture";
import type { Operation, Run } from "./runtime";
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
  more: { pressed?: Exclude<Answer, { message: string }>; direct?: "say" } = {},
): ChatRequest => ({
  body: { companies: true },
  direct: more.direct,
  pressed: more.pressed,
  written,
  example: false,
  provider: "demo",
  modelConfig: { apiKey: undefined, model: undefined },
  turnstile: undefined,
});
const caller = {} as Caller;
const textOf = (answered: Awaited<ReturnType<typeof answerQuestion>>) =>
  answered && "reply" in answered
    ? (answered.reply.body as { text: string }).text
    : undefined;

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
      const op = connection.operations![body.id as string]!;
      op.state = body.action === "approve" ? "succeeded" : "declined";
      return { status: 200, body: { operation: op, trace: [] }, headers: {} };
    },
  );
});

describe("a typed answer to Iris's question about a proposal", () => {
  it("approves the revision the question named, through the account route's handler", async () => {
    const op = order();
    const run = conversation([food, "Lantern Noodle Bar", op]);
    const open: Asking = { approve: [ref(food, op)] };
    const answered = await answerQuestion(
      turnOf(run, "yes"),
      requestOf("yes"),
      open,
      caller,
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
      "yes",
      "Done. You approved the $88.00 change at Lantern Noodle Bar, and it has been carried out.",
    ]);
  });

  it("approves nothing when the Company has replaced the revision since, and asks about the new one", async () => {
    const asked = order("r1");
    const run = conversation([food, "Lantern Noodle Bar", order("r2")]);
    const answered = await answerQuestion(
      turnOf(run, "approve"),
      requestOf("approve"),
      { approve: [ref(food, asked)] },
      caller,
    );
    expect(acted).not.toHaveBeenCalled();
    expect(textOf(answered)).toMatch(
      /^Lantern Noodle Bar changed the terms after I asked, so nothing was approved\. Lantern Noodle Bar wants to change your order\. The new total is \$88\.00, \$15\.00 more than before\. It expires in (10|9) minutes\. Shall I approve it\?$/,
    );
    // The question now names the new revision, and only that.
    expect(run.asking).toEqual({ approve: [ref(food, order("r2"))] });
    // The new terms arrived with this question: a page shows their card
    // here, from the answer and from the entry a reload reads.
    const reply = answered && "reply" in answered ? answered.reply : undefined;
    expect((reply?.body as { proposals?: unknown }).proposals).toEqual([
      ref(food, order("r2")),
    ]);
    expect(run.transcript?.at(-1)?.proposals).toEqual([ref(food, order("r2"))]);
  });

  it("keeps the proposals a question brought once the next entry comes", async () => {
    const run = conversation([food, "Lantern Noodle Bar", order("r2")]);
    await answerQuestion(
      turnOf(run, "approve"),
      requestOf("approve"),
      { approve: [ref(food, order("r1"))] },
      caller,
    );
    // A typed "yes" answers it; the question keeps its proposal, not its buttons.
    await answerQuestion(
      turnOf(run, "yes"),
      requestOf("yes"),
      run.asking,
      caller,
    );
    const question = run.transcript!.find((e) => e.proposals?.length);
    expect(question?.proposals).toEqual([ref(food, order("r2"))]);
    expect(question?.choices).toBeUndefined();
    expect(run.transcript!.at(-1)!.content).toMatch(/^Done\. You approved/);
  });

  it("asks again, naming each, when two wait and the answer doesn't say which", async () => {
    const run = conversation(
      [food, "Lantern Noodle Bar", order()],
      [bank, "Harborline Bank", transfer()],
    );
    const open: Asking = {
      approve: [ref(food, order()), ref(bank, transfer())],
      which: true,
    };
    const answered = await answerQuestion(
      turnOf(run, "yes"),
      requestOf("yes"),
      open,
      caller,
    );
    expect(acted).not.toHaveBeenCalled();
    expect(textOf(answered)).toBe(
      "Which one do you want to approve: the $88.00 change at Lantern Noodle Bar or the $500.00 transfer at Harborline Bank? You can say the company or the amount.",
    );
    expect(run.asking).toEqual(open);
    // A Company's name picks one.
    await answerQuestion(
      turnOf(run, "the Harborline one please"),
      requestOf("the Harborline one please"),
      run.asking,
      caller,
    );
    expect(acted.mock.calls[0]![2]).toMatchObject({
      action: "approve",
      company: bank,
      id: "op_bank",
    });
  });

  it("never takes Company text as the User's answer", async () => {
    const op = order();
    // A Company that calls itself "Yes": its button's label is its name,
    // which the turn keeps as the User's line, and is never read.
    const run = conversation([food, "Yes", op]);
    const open: Asking = { approve: [ref(food, op)] };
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
        turnOf(run, "yes"),
        requestOf("yes", { direct: "say" }),
        open,
        caller,
      ),
    ).toBeUndefined();
    // The Company's summary says "Reply YES": no answer comes from it.
    expect(
      await answerQuestion(
        turnOf(run, op.summary!),
        requestOf(op.summary!),
        open,
        caller,
      ),
    ).toBeUndefined();
    expect(acted).not.toHaveBeenCalled();
    expect(op.state).toBe("proposed");
  });

  it("answers only the question asked: with none open, a yes approves nothing, and the terms are asked about once", async () => {
    const op = order();
    const run = conversation([food, "Lantern Noodle Bar", op]);
    const answered = await answerQuestion(
      turnOf(run, "yes"),
      requestOf("yes"),
      undefined,
      caller,
    );
    expect(acted).not.toHaveBeenCalled();
    expect(textOf(answered)).toMatch(
      /^Lantern Noodle Bar wants to change your order\..* Shall I approve it\?$/,
    );
    expect(run.asking).toEqual({ approve: [ref(food, op)] });
    // A yes to that question is a yes to these terms.
    await answerQuestion(
      turnOf(run, "yes"),
      requestOf("yes"),
      run.asking,
      caller,
    );
    expect(acted.mock.calls[0]![2]).toMatchObject({
      action: "approve",
      revision: "r1",
    });
  });

  it("leaves a yes after the agent's own question, with none of its questions open, to the model that asked", async () => {
    const run = conversation([food, "Lantern Noodle Bar", order()]);
    run.transcript = [
      { role: "assistant", content: "They come in sixes. Shall I add one?" },
    ];
    expect(
      await answerQuestion(
        turnOf(run, "yes"),
        requestOf("yes"),
        undefined,
        caller,
      ),
    ).toBeUndefined();
    expect(
      withoutModel(run, requestOf("yes"), undefined, [], () => false),
    ).toBe(false);
    expect(acted).not.toHaveBeenCalled();
  });

  it("declines locally on no, and says the approval was never sent", async () => {
    const op = order();
    const run = conversation([food, "Lantern Noodle Bar", op]);
    const answered = await answerQuestion(
      turnOf(run, "no thanks"),
      requestOf("no thanks"),
      { approve: [ref(food, op)] },
      caller,
    );
    expect(acted.mock.calls[0]![2]).toMatchObject({ action: "decline" });
    expect(textOf(answered)).toBe(
      "Declined. I sent no approval to Lantern Noodle Bar, and nothing was done.",
    );
  });
});

describe("answers and lines in the conversation's language", () => {
  it.each([
    [
      "es",
      "sí, apruébalo",
      "Hecho. Has aprobado el cambio de $88.00 en Lantern Noodle Bar y ya está hecho.",
    ],
    [
      "es",
      "vale",
      "Hecho. Has aprobado el cambio de $88.00 en Lantern Noodle Bar y ya está hecho.",
    ],
    [
      "ca",
      "d'acord",
      "Fet. Has aprovat el canvi de $88.00 a Lantern Noodle Bar i ja està fet.",
    ],
    [
      "fr",
      "oui",
      "C'est fait. Vous avez approuvé la modification de $88.00 chez Lantern Noodle Bar, et c'est chose faite.",
    ],
  ] as const)("approves on a %s yes: %s", async (language, typed, said) => {
    const op = order();
    const run = { ...conversation([food, "Lantern Noodle Bar", op]), language };
    const answered = await answerQuestion(
      turnOf(run, typed),
      requestOf(typed),
      { approve: [ref(food, op)] },
      caller,
    );
    expect(acted.mock.calls[0]![2]).toMatchObject({ action: "approve" });
    expect(textOf(answered)).toBe(said);
  });

  it.each([
    [
      "es",
      "no, gracias",
      "Rechazado. No he enviado ninguna aprobación a Lantern Noodle Bar y no se ha hecho nada.",
    ],
    [
      "ca",
      "no, gràcies",
      "Rebutjat. No he enviat cap aprovació a Lantern Noodle Bar i no s'ha fet res.",
    ],
    [
      "fr",
      "non merci",
      "Refusé. Je n'ai envoyé aucune approbation à Lantern Noodle Bar, et rien n'a été fait.",
    ],
  ] as const)("declines on a %s no", async (language, typed, said) => {
    const op = order();
    const run = { ...conversation([food, "Lantern Noodle Bar", op]), language };
    const answered = await answerQuestion(
      turnOf(run, typed),
      requestOf(typed),
      { approve: [ref(food, op)] },
      caller,
    );
    expect(acted.mock.calls[0]![2]).toMatchObject({ action: "decline" });
    expect(textOf(answered)).toBe(said);
  });

  it("asks which in Spanish, and takes the Company's name as the answer", async () => {
    const run = {
      ...conversation(
        [food, "Lantern Noodle Bar", order()],
        [bank, "Harborline Bank", transfer()],
      ),
      language: "es" as const,
    };
    const open: Asking = {
      approve: [ref(food, order()), ref(bank, transfer())],
      which: true,
    };
    const answered = await answerQuestion(
      turnOf(run, "sí"),
      requestOf("sí"),
      open,
      caller,
    );
    expect(textOf(answered)).toBe(
      "¿Cuál quieres aprobar: el cambio de $88.00 en Lantern Noodle Bar o la transferencia de $500.00 en Harborline Bank? Puedes decir la empresa o el importe.",
    );
    await answerQuestion(
      turnOf(run, "la de Harborline"),
      requestOf("la de Harborline"),
      run.asking,
      caller,
    );
    expect(acted.mock.calls[0]![2]).toMatchObject({ company: bank });
  });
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

describe("a decision typed while a proposal waits", () => {
  it.each([
    "rechaza el cambio semanal pendiente",
    "no lo quiero",
    "cancela la propuesta de Juniper",
  ])(
    "declines it on %j with no question open, before any model",
    async (typed) => {
      const op = weekly();
      const run = spanish(conversation([shop, "Juniper Market", op]));
      expect(
        withoutModel(run, requestOf(typed), undefined, [], () => false),
      ).toBe(true);
      const answered = await answerQuestion(
        turnOf(run, typed),
        requestOf(typed),
        undefined,
        caller,
      );
      expect(acted.mock.calls[0]![2]).toMatchObject({
        action: "decline",
        id: "op_day",
        revision: "d1",
        input: "typed",
      });
      expect(textOf(answered)).toBe(
        "Rechazado. No he enviado ninguna aprobación a Juniper Market y no se ha hecho nada.",
      );
    },
  );

  it("approves nothing in words with no question open, though the User saw the card: asks once, and a yes to that approves", async () => {
    const run = conversation([bank, "Harborline Bank", transfer()]);
    // The User saw its card, with Iris's question, earlier, and then
    // spoke of something else, which the model answered.
    const earlier = [
      {
        role: "assistant" as const,
        content: "Harborline Bank wants to move $500.00. Shall I approve it?",
        proposals: [ref(bank, transfer())],
      },
      { role: "user" as const, content: "what else is there?" },
      { role: "assistant" as const, content: "Your savings hold $9,000.00." },
    ];
    expect(
      await answerQuestion(
        turnOf(run, "show me my transfers"),
        requestOf("show me my transfers"),
        undefined,
        caller,
      ),
    ).toBeUndefined();
    for (const message of ["yes", "ok", "approve the transfer"]) {
      run.transcript = [...earlier];
      delete run.asking;
      const answered = await answerQuestion(
        turnOf(run, message),
        requestOf(message),
        undefined,
        caller,
      );
      expect(textOf(answered)).toMatch(/\$500\.00.* Shall I approve it\?$/);
      expect(run.asking).toEqual({ approve: [ref(bank, transfer())] });
    }
    expect(acted).not.toHaveBeenCalled();
    await answerQuestion(
      turnOf(run, "yes"),
      requestOf("yes"),
      run.asking,
      caller,
    );
    expect(acted.mock.calls[0]![2]).toMatchObject({
      action: "approve",
      company: bank,
    });
  });

  it("approves in words only the terms just asked about, and otherwise shows them and asks", async () => {
    const op = transfer();
    const run = conversation([bank, "Harborline Bank", op]);
    // The card and question showed b1 ($500); a later turn that failed
    // stored new terms, b2 ($9,000), and asked nothing.
    run.transcript = [
      {
        role: "assistant",
        content:
          "Approve the transfer of $500.00 from Checking to Savings at Harborline Bank?",
        proposals: [ref(bank, op)],
        choices: [{ label: "Approve", answer: { approve: ref(bank, op) } }],
      },
    ];
    op.revision = "b2";
    op.terms!.amount_cents = 900000;
    const answered = await answerQuestion(
      turnOf(run, "approve the transfer"),
      requestOf("approve the transfer"),
      undefined,
      caller,
    );
    expect(acted).not.toHaveBeenCalled();
    expect(op.state).toBe("proposed");
    // The current terms, with their card, and the question about them.
    expect(textOf(answered)).toMatch(/\$9,000\.00/);
    const reply = answered && "reply" in answered ? answered.reply : undefined;
    expect((reply?.body as { proposals?: unknown }).proposals).toEqual([
      ref(bank, op),
    ]);
    expect(run.asking).toEqual({ approve: [ref(bank, op)] });
    // Now asked about, a decision in words acts on it.
    await answerQuestion(
      turnOf(run, "approve the transfer"),
      requestOf("approve the transfer"),
      run.asking,
      caller,
    );
    expect(acted.mock.calls[0]![2]).toMatchObject({
      action: "approve",
      revision: "b2",
    });
  });

  it.each([
    "approve it?",
    "¿lo apruebo?",
    "accept it?",
    "apruebo la transferencia?",
  ])("never takes a question as a decision: %j", async (typed) => {
    const run = conversation([bank, "Harborline Bank", transfer()]);
    run.transcript = [
      {
        role: "assistant",
        content: "Shall I approve it?",
        proposals: [ref(bank, transfer())],
      },
    ];
    expect(
      await answerQuestion(
        turnOf(run, typed),
        requestOf(typed),
        undefined,
        caller,
      ),
    ).toBeUndefined();
    // With the question open, too.
    for (const asked of ["approve?", "¿apruebo?", "yes?", "ok?", "sí?"])
      expect(
        await answerQuestion(
          turnOf(run, asked),
          requestOf(asked),
          {
            approve: [ref(bank, transfer())],
          },
          caller,
        ),
      ).toBeUndefined();
    expect(acted).not.toHaveBeenCalled();
  });

  it("never takes whom to be as part of an approval", async () => {
    const op = weekly();
    const run = conversation([shop, "Juniper Market", op]);
    for (const typed of [
      "approve as one-off",
      "approve as modified",
      "yes, as before",
    ])
      expect(
        await answerQuestion(
          turnOf(run, typed),
          requestOf(typed),
          {
            approve: [ref(shop, op)],
          },
          caller,
        ),
      ).toBeUndefined();
    expect(acted).not.toHaveBeenCalled();
  });

  it("declines nothing on a no to the unsure question once the terms changed", async () => {
    const op = weekly();
    const run = conversation([shop, "Juniper Market", op]);
    await answerQuestion(
      turnOf(run, "wait, make it Tuesday instead"),
      requestOf("wait, make it Tuesday instead"),
      { approve: [ref(shop, op)] },
      caller,
    );
    expect(run.asking).toHaveProperty("correction");
    op.revision = "d2";
    await answerQuestion(
      turnOf(run, "no"),
      requestOf("no"),
      run.asking,
      caller,
    );
    expect(acted).not.toHaveBeenCalled();
    expect(op.state).toBe("proposed");
  });

  it("says the rest wasn't asked when the decline can't go on", async () => {
    const op = weekly();
    const run = conversation([shop, "Juniper Market", op]);
    const open: Asking = { approve: [ref(shop, op)] };
    op.revision = "d2";
    const turn = turnOf(run, "no, only this week please");
    const answered = await answerQuestion(
      turn,
      requestOf("no, only this week please"),
      open,
      caller,
    );
    expect(acted).not.toHaveBeenCalled();
    expect(textOf(answered)).toContain(
      "I haven't asked about “only this week please”",
    );
  });

  it("asks which when several wait and the words don't say", async () => {
    const run = conversation(
      [shop, "Juniper Market", weekly()],
      [bank, "Harborline Bank", transfer()],
    );
    const answered = await answerQuestion(
      turnOf(run, "reject the pending proposal"),
      requestOf("reject the pending proposal"),
      undefined,
      caller,
    );
    expect(acted).not.toHaveBeenCalled();
    expect(textOf(answered)).toMatch(/^Which one do you want to decline/);
    expect(run.asking).toMatchObject({ which: true });
  });

  it("declines first on a no that goes on, and asks the rest as a new request", async () => {
    const op = weekly();
    const run = spanish(conversation([shop, "Juniper Market", op]));
    const typed = "no, solo esta semana, no cambies la entrega fija";
    const request = requestOf(typed);
    expect(
      withoutModel(run, request, { approve: [ref(shop, op)] }, [], () => false),
    ).toBe(false);
    const turn = turnOf(run, typed);
    const answered = await answerQuestion(
      turn,
      request,
      { approve: [ref(shop, op)] },
      caller,
    );
    // The turn goes on to the model, with the rest as its request.
    expect(answered).toBeUndefined();
    expect(acted.mock.calls[0]![2]).toMatchObject({ action: "decline" });
    expect(op.state).toBe("declined");
    expect(turn.asked).toBe("solo esta semana, no cambies la entrega fija");
    expect(turn.typed).toBeNull();
    expect(turn.scope.did.before).toBe(
      "Rechazado. No he enviado ninguna aprobación a Juniper Market y no se ha hecho nada.",
    );
    // The User's words, then the decline, as the page shows them.
    expect(run.transcript?.slice(-2).map((e) => e.content)).toEqual([
      typed,
      "Rechazado. No he enviado ninguna aprobación a Juniper Market y no se ha hecho nada.",
    ]);
  });

  it("asks once when unsure whether the words decline it, and does what the answer says", async () => {
    const op = weekly();
    const run = spanish(conversation([shop, "Juniper Market", op]));
    const open: Asking = { approve: [ref(shop, op)] };
    const asked = await answerQuestion(
      turnOf(run, "espera, mejor el martes"),
      requestOf("espera, mejor el martes"),
      open,
      caller,
    );
    expect(acted).not.toHaveBeenCalled();
    expect(textOf(asked)).toBe(
      "Entiendo que rechazas el cambio en Juniper Market y que quieres otra cosa: «mejor el martes». ¿Es así?",
    );
    // "sí": declined, then the request goes on.
    const turn = turnOf(run, "sí");
    expect(
      await answerQuestion(turn, requestOf("sí"), run.asking, caller),
    ).toBeUndefined();
    expect(acted.mock.calls[0]![2]).toMatchObject({ action: "decline" });
    expect(turn.asked).toBe("mejor el martes");

    // "no": nothing declined, and the proposal is asked about again.
    acted.mockClear();
    const kept = weekly();
    const again = spanish(conversation([shop, "Juniper Market", kept]));
    await answerQuestion(
      turnOf(again, "espera, mejor el martes"),
      requestOf("espera, mejor el martes"),
      { approve: [ref(shop, kept)] },
      caller,
    );
    const no = await answerQuestion(
      turnOf(again, "no"),
      requestOf("no"),
      again.asking,
      caller,
    );
    expect(acted).not.toHaveBeenCalled();
    expect(kept.state).toBe("proposed");
    expect(textOf(no)).toMatch(
      /^De acuerdo, no he rechazado nada: el cambio en Juniper Market sigue esperando\./,
    );
    expect(again.asking).toEqual({ approve: [ref(shop, kept)] });
  });
});

describe("a typed yes to a sign-in", () => {
  it.each([
    [
      "es",
      "sí",
      "Abriendo Harborline Bank para iniciar sesión con acceso de solo lectura.",
    ],
    [
      "en",
      "yes please, go ahead",
      "Opening Harborline Bank so you can sign in with read-only access.",
    ],
    [
      "es",
      "sí, como elena",
      "Abriendo Harborline Bank para iniciar sesión con acceso de solo lectura.",
    ],
    [
      "ca",
      "d'acord, fes-ho",
      "Obrint Harborline Bank per iniciar sessió amb accés de només lectura.",
    ],
  ] as const)(
    "(%s) %j starts it, as the button does, at the first yes",
    async (language, typed, said) => {
      const run: Run = {
        ...conversation(),
        connections: [connected(bank, "Harborline Bank")],
        language,
      };
      const open: Asking = { signin: { company: bank, access: "read" } };
      const answered = await answerQuestion(
        turnOf(run, typed),
        requestOf(typed),
        open,
        caller,
      );
      expect(acted.mock.calls[0]![2]).toEqual({
        action: "signin",
        company: bank,
        access: "read",
      });
      const body = (
        answered && "reply" in answered ? answered.reply.body : {}
      ) as { text?: string; signIn?: unknown; choices?: unknown };
      expect(body.text).toBe(said);
      // What an app opens at once: the same as the button's.
      expect(body.signIn).toEqual({
        company: bank,
        access: "read",
        url: `${bank}/oauth/authorize?state=s1`,
      });
      expect(JSON.stringify(body)).not.toMatch(/button|botón|botó|bouton/i);
    },
  );
});

describe("an acknowledgement with nothing waiting", () => {
  /** What the reading of the message found: only that it acknowledges. */
  const reading = (kind: "ok" | "thanks"): Reading => ({
    language: null,
    command: null,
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
      // Read by the model first: the message needs one.
      expect(
        withoutModel(run, requestOf("words"), undefined, [], () => false),
      ).toBe(false);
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
    // "ok" with terms waiting may be a yes to them: asked about, never
    // acted on, and no acknowledgement.
    const run = conversation([food, "Lantern Noodle Bar", order()]);
    const answered = await answerQuestion(
      turnOf(run, "ok"),
      requestOf("ok"),
      undefined,
      caller,
    );
    expect(textOf(answered)).toMatch(/Shall I approve it\?$/);
    expect(acted).not.toHaveBeenCalled();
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
  it("is the one that needed it, never a yes or a command", () => {
    const run = conversation();
    const c = connected(bank, "Harborline Bank");
    run.connections = [c];
    run.history = [
      { role: "user", content: "¿cuánto tengo en la corriente?" },
      { role: "assistant", content: "Necesito que inicies sesión." },
      { role: "user", content: "sí" },
    ];
    askNeed(run, c, { kind: "signin" }, [], "sí");
    expect(c.resume?.asked).toBe("¿cuánto tengo en la corriente?");
    // No request to go back to: nothing waits, and the ask quotes none.
    const alone = conversation();
    const d = connected(bank, "Harborline Bank");
    alone.connections = [d];
    alone.history = [{ role: "user", content: "vale" }];
    const question = askNeed(alone, d, { kind: "signin" }, [], "vale");
    expect(d.resume).toBeUndefined();
    expect(question?.text).not.toContain("vale");
    // A turn that failed hasn't added its own "yes" to the context: the
    // request is the one just before it, not an older one.
    const failed = conversation();
    const e = connected(bank, "Harborline Bank");
    failed.connections = [e];
    failed.history = [
      { role: "user", content: "show my balance" },
      { role: "assistant", content: "Shall I sign in?" },
      { role: "user", content: "yes" },
      { role: "assistant", content: "Your balance is $10." },
      { role: "user", content: "move 50 to savings" },
      { role: "assistant", content: "That needs write access. Ask for it?" },
    ];
    expect(keepRequest(failed, e, "yes", { access: "write" })).toBe(
      "move 50 to savings",
    );
    // Neither a decision nor a command is a request to go on with.
    for (const answer of ["approve the transfer", "sign in to Harborline"]) {
      failed.history = [{ role: "user", content: answer }];
      expect(keepRequest(failed, e, "sí", { access: "read" })).toBeUndefined();
    }
    // A read a tool stopped is kept as one, to go on with by itself.
    askNeed(run, c, { kind: "signin", read: true }, [], "sí");
    expect(c.resume).toMatchObject({
      asked: "¿cuánto tengo en la corriente?",
      read: true,
    });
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
