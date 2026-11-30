import { describe, expect, it } from "vitest";
import { typedAnswer } from "./company-commands";
import { DEMO_EXAMPLES } from "./demo-examples";
import {
  acknowledgement,
  approvalUnasked,
  readApproval,
  SAYS_YES,
  saysOutcome,
  tryAgain,
  yesOrNo,
  type Named,
} from "./typed-answers";

describe("yesOrNo", () => {
  it.each([
    ["yes", "yes"],
    ["Yes.", "yes"],
    ["yes please", "yes"],
    ["Yes, please!", "yes"],
    ["ok", "yes"],
    ["OK, go ahead", "yes"],
    ["sure", "yes"],
    ["go ahead", "yes"],
    ["do it", "yes"],
    ["yep", "yes"],
    ["Sounds good", "yes"],
    ["no", "no"],
    ["No thanks", "no"],
    ["nope", "no"],
    ["not now", "no"],
    ["cancel", "no"],
    ["Don't", "no"],
    ["don't do it", "no"],
    ["never mind", "no"],
    ["no, cancel it", "no"],
  ])("reads %j as %s", (text, answer) => {
    expect(yesOrNo(text)).toBe(answer);
  });

  it.each([
    "yes and show me the menu",
    "what are your products?",
    "ok but first tell me the fee",
    "maybe",
    "no idea what that means",
    "approve",
    "",
  ])("reads %j as neither", (text) => {
    expect(yesOrNo(text)).toBeUndefined();
  });

  it("takes a question's own verbs as a yes, and only for that question", () => {
    expect(yesOrNo("approve it", SAYS_YES.approve)).toBe("yes");
    expect(yesOrNo("yes, approve", SAYS_YES.approve)).toBe("yes");
    expect(yesOrNo("sign me in", SAYS_YES.signin)).toBe("yes");
    expect(yesOrNo("sign me in", SAYS_YES.approve)).toBeUndefined();
    expect(yesOrNo("carry on", SAYS_YES.resume)).toBe("yes");
    expect(yesOrNo("decline", SAYS_YES.approve)).toBe("no");
  });

  it("leaves a long message alone, whatever it begins with", () => {
    expect(yesOrNo(`yes ${"really ".repeat(30)}`)).toBeUndefined();
  });
});

describe("readApproval", () => {
  const lantern: Named = {
    names: ["Lantern Noodle Bar", "restaurant"],
    cents: 8800,
    noun: "change",
  };
  const harborline: Named = {
    names: ["Harborline Bank", "bank"],
    cents: 50000,
    noun: "transfer",
  };

  it.each([
    ["yes", "approve"],
    ["approve", "approve"],
    ["Approve it.", "approve"],
    ["yes, approve it please", "approve"],
    ["ok", "approve"],
    ["no", "decline"],
    ["decline", "decline"],
    ["No thanks", "decline"],
  ] as const)(
    "with one proposal asked about, %j decides it",
    (text, decision) => {
      expect(readApproval(text, [lantern])).toEqual({ decision, picked: 0 });
    },
  );

  it.each([
    "yes and also add a gyoza",
    "what is the fee?",
    "show me my orders",
    "lantern",
    "the $88 one",
  ])("with one proposal, %j is no answer", (text) => {
    expect(readApproval(text, [lantern])).toBeUndefined();
  });

  it.each([
    ["approve the Lantern one", 0, "approve"],
    ["yes, Lantern", 0, "approve"],
    ["approve the $88.00 change", 0, "approve"],
    ["approve 88", 0, "approve"],
    ["yes the bank", 1, "approve"],
    ["approve the transfer", 1, "approve"],
    ["approve the $500 transfer at Harborline", 1, "approve"],
    ["decline the transfer", 1, "decline"],
    ["no to the Harborline one", 1, "decline"],
    ["the Lantern one", 0, "approve"],
    ["$500", 1, "approve"],
  ] as const)(
    "with two, %j picks one by its Company, amount or kind",
    (text, picked, decision) => {
      expect(readApproval(text, [lantern, harborline], true)).toEqual({
        decision,
        picked,
      });
    },
  );

  it.each([
    ["yes", "approve"],
    ["ok go ahead", "approve"],
    ["no", "decline"],
    ["approve the $99 one", "approve"],
    ["approve Lantern and the bank", "approve"],
    ["approve the $500 change at Lantern", "approve"],
  ] as const)(
    "with two, %j doesn't say which: asked again",
    (text, decision) => {
      expect(readApproval(text, [lantern, harborline], true)).toEqual({
        unclear: decision,
      });
    },
  );

  it("leaves words it can't read either way as a message", () => {
    // "Not the Harborline one" could mean either: nothing is decided.
    expect(
      readApproval("no, not the Harborline one", [lantern, harborline], true),
    ).toBeUndefined();
    expect(
      readApproval(
        "approve the one for my landlord",
        [lantern, harborline],
        true,
      ),
    ).toBeUndefined();
  });

  it("takes a reference alone only when the question asked which", () => {
    expect(
      readApproval("Lantern", [lantern, harborline], false),
    ).toBeUndefined();
    expect(readApproval("Lantern", [lantern, harborline], true)).toEqual({
      decision: "approve",
      picked: 0,
    });
  });

  it("reads nothing into a Company's name that sounds like an answer", () => {
    // A Company may call itself anything; its name is a reference, never
    // a yes.
    const odd: Named = { names: ["Approve Ltd"], cents: 100, noun: "change" };
    expect(readApproval("approve", [odd])).toBeUndefined();
    expect(readApproval("yes", [odd])).toEqual({
      decision: "approve",
      picked: 0,
    });
  });
});

describe("tryAgain", () => {
  it.each([
    "try again",
    "Try again.",
    "please try again",
    "retry",
    "again",
    "try that again",
  ])("reads %j", (text) => expect(tryAgain(text)).toBe(true));
  it.each(["try again with the bank", "again, but for Lantern", "yes"])(
    "leaves %j",
    (text) => expect(tryAgain(text)).toBe(false),
  );
});

describe("answers in Spanish, Catalan and French", () => {
  it.each([
    // Spanish
    ["sí", "yes"],
    ["Sí, por favor", "yes"],
    ["vale", "yes"],
    ["claro", "yes"],
    ["de acuerdo", "yes"],
    ["adelante", "yes"],
    ["sí, hazlo", "yes"],
    ["no", "no"],
    ["no, gracias", "no"],
    ["ahora no", "no"],
    ["cancela", "no"],
    ["mejor no", "no"],
    // Catalan
    ["d'acord", "yes"],
    ["sí, si us plau", "yes"],
    ["endavant", "yes"],
    ["fes-ho", "yes"],
    ["no, gràcies", "no"],
    ["ara no", "no"],
    ["millor no", "no"],
    // French
    ["oui", "yes"],
    ["Oui, s'il vous plaît", "yes"],
    ["d'accord", "yes"],
    ["vas-y", "yes"],
    ["ça marche", "yes"],
    ["non", "no"],
    ["non merci", "no"],
    ["pas maintenant", "no"],
    ["annule", "no"],
  ] as const)("reads %j as %s", (text, answer) => {
    expect(yesOrNo(text)).toBe(answer);
  });

  it("reads each question's own verbs in each language", () => {
    for (const approve of [
      "aprueba",
      "apruébalo",
      "sí, apruébalo",
      "aprova-ho",
      "l'aprovo",
      "approuve-le",
      "j'approuve",
    ])
      expect(yesOrNo(approve, SAYS_YES.approve)).toBe("yes");
    for (const signin of ["inicia sesión", "inicia sessió", "connecte-moi"])
      expect(yesOrNo(signin, SAYS_YES.signin)).toBe("yes");
    for (const signout of [
      "cierra sesión",
      "tanca la sessió",
      "déconnecte-moi",
    ])
      expect(yesOrNo(signout, SAYS_YES.signout)).toBe("yes");
    for (const resume of ["sí, sigue", "continua", "continuez"])
      expect(yesOrNo(resume, SAYS_YES.resume)).toBe("yes");
    for (const talk of ["hablar", "parlar", "parler"])
      expect(yesOrNo(talk, SAYS_YES.invitation)).toBe("yes");
    // A question's verb answers that question alone.
    expect(yesOrNo("aprueba", SAYS_YES.signin)).toBeUndefined();
  });

  it("leaves anything more than an answer as a message", () => {
    for (const text of [
      "sí, pero primero dime el total",
      "no sé, ¿cuánto cuesta?",
      "oui mais combien ça coûte ?",
      "d'acord, i quin és el total?",
      "muéstrame mis pedidos",
    ])
      expect(yesOrNo(text, SAYS_YES.approve)).toBeUndefined();
  });

  const two: Named[] = [
    { names: ["Lantern Noodle Bar"], cents: 8800, noun: "change" },
    { names: ["Harborline Bank"], cents: 50000, noun: "transfer" },
  ];
  it.each([
    ["aprueba la de Lantern", { decision: "approve", picked: 0 }],
    ["sí, la transferencia", { decision: "approve", picked: 1 }],
    ["no, el cambio de 88", { decision: "decline", picked: 0 }],
    ["la de Harborline", { decision: "approve", picked: 1 }],
    ["aprova la de Harborline", { decision: "approve", picked: 1 }],
    ["rebutja el canvi", { decision: "decline", picked: 0 }],
    ["approuve le virement", { decision: "approve", picked: 1 }],
    ["non, celle de Lantern", undefined],
    ["oui, chez Lantern", { decision: "approve", picked: 0 }],
    ["sí", { unclear: "approve" }],
  ] as const)("picks a proposal from %j", (text, read) => {
    expect(readApproval(text, two, true)).toEqual(read);
  });

  it("answers the question about removing a Company in each language", () => {
    const asked = { remove: ["https://food.example"] };
    for (const yes of [
      "yes, remove it",
      "sí, quítala",
      "d'acord, treu-la",
      "oui, retire-la",
      "go ahead",
    ])
      expect(typedAnswer(yes, asked)).toEqual({ remove: asked.remove });
    for (const no of [
      "no, keep it",
      "no, mantenla",
      "no, mantingues-la",
      "non, garde-la",
      "cancel",
    ])
      expect(typedAnswer(no, asked)).toEqual({ keep: asked.remove });
    expect(typedAnswer("quita las naranjas", asked)).toBeUndefined();
    // Removal's verbs answer that question alone.
    expect(yesOrNo("quítala", Object.values(SAYS_YES).flat())).toBeUndefined();
  });

  it.each([
    "inténtalo de nuevo",
    "otra vez",
    "torna-ho a provar",
    "un altre cop",
    "réessaie",
    "encore une fois",
  ])("reads %j as try again", (text) => expect(tryAgain(text)).toBe(true));
});

describe("saysOutcome", () => {
  it.each([
    ["It was done", "done"],
    ["Yes, it was done.", "done"],
    ["I checked, it went through", "done"],
    ["it wasn't done", "not_done"],
    ["No, it didn't happen", "not_done"],
    ["Sí, se hizo", "done"],
    ["Ya está hecho", "done"],
    ["No, no se hizo", "not_done"],
    ["Es va fer", "done"],
    ["Sí, s'ha fet", "done"],
    ["No es va fer", "not_done"],
    ["C'est fait", "done"],
    ["Non, ça n'a pas été fait", "not_done"],
    ["Ce n'est pas fait", "not_done"],
  ])("reads %j as %s", (text, outcome) => {
    expect(saysOutcome(text)).toBe(outcome);
  });

  it.each([
    "yes",
    "no",
    "done with my orders, what else is there?",
    "was it done?",
    "make sure it was done before Friday",
    "it was done".repeat(20),
  ])("reads nothing in %j", (text) => {
    expect(saysOutcome(text)).toBeUndefined();
  });
});

describe("a yes or no with words around it", () => {
  it.each([
    // A persona to sign in as, manners, "go ahead": still the yes.
    ["sí, como elena", "yes"],
    ["vale, adelante con eso", "yes"],
    ["yes please, go ahead", "yes"],
    ["d'acord, fes-ho", "yes"],
    ["ok, as Marcus", "yes"],
    ["oui, vas-y s'il te plaît", "yes"],
    ["sure thing, go for it", "yes"],
    ["claro, adelante por favor", "yes"],
    ["d'accord, en tant que Léa", "yes"],
    ["no, gracias", "no"],
    ["nah, leave it", "no"],
  ] as const)("reads %j as %s", (text, answer) => {
    expect(yesOrNo(text, SAYS_YES.signin, [], { persona: true })).toBe(answer);
  });

  it.each([
    // What follows is another request: a message, not the yes.
    "sí, pero paga desde ahorros",
    "yes, but pay from savings",
    "d'acord, però des dels estalvis",
    "oui, mais depuis l'épargne",
    "sí, como elena y luego enséñame la cesta",
    "yes as soon as you check the fee",
  ])("leaves %j as a message", (text) => {
    expect(yesOrNo(text, SAYS_YES.signin)).toBeUndefined();
  });
});

describe("acknowledgement", () => {
  it.each([
    ["ok", "ok"],
    ["vale", "ok"],
    ["Perfecto.", "ok"],
    ["got it, thanks", "thanks"],
    ["gracias", "thanks"],
    ["moltes gràcies!", "thanks"],
    ["merci beaucoup", "thanks"],
    ["d'accord, merci", "thanks"],
    ["genial", "ok"],
  ] as const)("reads %j", (text, kind) => {
    expect(acknowledgement(text)).toBe(kind);
  });
  it.each([
    "ok, show me my orders",
    "gracias, ¿y mi saldo?",
    "no",
    "perfecto, cámbialo al sábado",
  ])("leaves %j as a message", (text) => {
    expect(acknowledgement(text)).toBeUndefined();
  });
});

describe("a decision on a proposal, in other words", () => {
  const delivery: Named = {
    names: ["Juniper Market", "Juniper"],
    noun: "change",
  };
  const transfer: Named = {
    names: ["Harborline Bank"],
    cents: 50000,
    noun: "transfer",
  };

  it.each([
    "rechaza el cambio semanal pendiente",
    "no lo quiero",
    "cancela la propuesta de Juniper",
    "reject the pending change",
    "I don't want it",
    "je n'en veux pas",
    "rebutja la proposta pendent",
    "no, no la quiero, gracias",
  ])("declines the one asked about on %j", (text) => {
    expect(readApproval(text, [delivery])).toEqual({
      decision: "decline",
      picked: 0,
    });
  });

  it.each([
    ["rechaza el cambio semanal pendiente", [delivery], 0, "decline"],
    ["no lo quiero", [delivery], 0, "decline"],
    ["cancela la propuesta de Juniper", [delivery, transfer], 0, "decline"],
    ["approve the transfer", [delivery, transfer], 1, "approve"],
    ["sí, apruébalo", [delivery], 0, "approve"],
    ["refuse the $500 transfer", [delivery, transfer], 1, "decline"],
    ["annule la modification en attente", [delivery], 0, "decline"],
  ] as const)(
    "with no question open, takes %j as a decision aimed at a proposal",
    (text, asked, picked, decision) => {
      expect(
        readApproval(text, asked, asked.length > 1, { unasked: true }),
      ).toEqual({ decision, picked });
    },
  );

  it.each([
    "sí",
    "no",
    "ok",
    "cancela",
    "rechaza",
    "cancela mi pedido de mañana",
    "no, solo esta semana",
    "approve",
  ])("with no question open, leaves %j as a message", (text) => {
    expect(
      readApproval(text, [delivery], false, { unasked: true }),
    ).toBeUndefined();
  });

  it("asks which when several wait and the decision doesn't say", () => {
    expect(
      readApproval(
        "rechaza la propuesta pendiente",
        [delivery, transfer],
        true,
        { unasked: true },
      ),
    ).toEqual({ unclear: "decline" });
  });

  it.each([
    [
      "no, solo esta semana, no cambies la entrega fija",
      "solo esta semana, no cambies la entrega fija",
    ],
    [
      "No. Only this week please, keep the weekly day",
      "Only this week please, keep the weekly day",
    ],
    ["non, seulement cette semaine", "seulement cette semaine"],
    ["mejor no, muévela solo el martes", "muévela solo el martes"],
    ["cancela eso; quiero otra cosa distinta", "quiero otra cosa distinta"],
  ])("declines first on %j, and leaves the rest as a request", (text, rest) => {
    expect(readApproval(text, [delivery])).toEqual({
      decision: "decline",
      picked: 0,
      rest,
    });
  });

  it.each([
    ["no solo esta semana", "no solo esta semana"],
    ["espera, mejor el sábado", "mejor el sábado"],
    ["wait, make it Tuesday instead", "make it Tuesday instead"],
    ["attends, plutôt mardi", "plutôt mardi"],
  ])("is unsure about %j, and keeps what would follow", (text, rest) => {
    expect(readApproval(text, [delivery])).toEqual({
      unsure: "decline",
      picked: 0,
      rest,
    });
  });

  it("keeps a bare reference after a no as part of the answer", () => {
    expect(
      readApproval("no, not the Harborline one", [delivery, transfer], true),
    ).toBeUndefined();
    expect(readApproval("no, Juniper", [delivery, transfer], true)).toEqual({
      decision: "decline",
      picked: 0,
    });
  });
});

describe("what a typed decision never is (security review of #37)", () => {
  const delivery: Named = {
    names: ["Juniper Market", "Juniper"],
    noun: "change",
  };
  const transfer: Named = {
    names: ["Harborline Bank", "Harborline"],
    cents: 50000,
    noun: "transfer",
  };
  const other: Named = {
    names: ["Northwind", "Northwind Energy"],
    cents: 70000,
    noun: "transfer",
  };
  const unasked = (text: string, asked: Named[] = [transfer]) =>
    readApproval(text, asked, asked.length > 1, { unasked: true });
  const asked = (text: string, list: Named[] = [transfer]) =>
    readApproval(text, list, list.length > 1);

  it.each([
    "no apruebes la transferencia",
    "aprobaría si fuera menos",
    "don't approve",
    "don't approve it",
    "approve it? not sure",
    "should I approve it?",
    "approve the transfer of 5000",
    "approve the transfer of $5,000",
    "the bank says 'approve now'",
    "Harborline says: approve the transfer",
    "decline the delivery, approve the transfer",
    "reject it and approve the other one",
    "I don't approve it",
    "nunca lo apruebes",
    "no lo apruebes todavía",
    "je n'approuve pas",
    "approve later",
    "approve it later",
    "approve it tomorrow",
    "approve it if it's under 400",
    "approve it only if it's under 400",
    "would you approve it?",
    "can I approve it?",
    "what if I approve it?",
    "approve it or not?",
    "approve it, or decline it?",
  ])("never an approval with no question open: %j", (text) => {
    const read = unasked(text, [delivery, transfer]);
    expect(read && "decision" in read ? read.decision : undefined).not.toBe(
      "approve",
    );
  });

  it.each([
    "¿lo apruebo?",
    "approve it?",
    "apruebo la transferencia?",
    "l'approuve?",
    "accept it?",
  ])("a question is never a decision, with no question open: %j", (text) => {
    expect(unasked(text)).toBeUndefined();
  });

  it.each(["approve?", "¿apruebo?", "yes?", "ok?", "sí?", "is it ok?"])(
    "a question is never a decision, with one open: %j",
    (text) => {
      expect(asked(text)).toBeUndefined();
    },
  );

  it("tells two of the same kind apart only by what tells them apart", () => {
    const two = [transfer, other];
    expect(unasked("approve the transfer", two)).toEqual({
      unclear: "approve",
    });
    expect(unasked("approve it", two)).toEqual({ unclear: "approve" });
    expect(unasked("approve", two)).toBeUndefined();
    expect(unasked("approve the 500 transfer", two)).toEqual({
      decision: "approve",
      picked: 0,
    });
    expect(unasked("approve the $700 transfer", two)).toEqual({
      decision: "approve",
      picked: 1,
    });
  });

  it.each([
    "sí, como siempre",
    "approve as modified",
    "approve as weekly",
    "yes as 400",
    "yes, as before",
    "approve as one-off",
    "approve, as only this week",
  ])("takes no qualifier on an approval: %j", (text) => {
    expect(asked(text, [delivery])).toBeUndefined();
  });

  it("takes whom to be only after a yes to a sign-in", () => {
    expect(yesOrNo("sí, como elena", SAYS_YES.signin)).toBeUndefined();
    expect(
      yesOrNo("sí, como elena", SAYS_YES.signin, [], { persona: true }),
    ).toBe("yes");
  });

  it("needs every amount to be the one proposal's, read as people write them", () => {
    expect(unasked("approve the 500 and 5000 transfers")).toEqual({
      unclear: "approve",
    });
    expect(unasked("aprueba la de 500,50")).toEqual({ unclear: "approve" });
    expect(unasked("approve the 1.000 transfer")).toEqual({
      unclear: "approve",
    });
    expect(unasked("approve the transfer of 500,00")).toEqual({
      decision: "approve",
      picked: 0,
    });
    expect(unasked("approve the transfer of $1,000")).toEqual({
      unclear: "approve",
    });
  });

  it("never reads a demo example as a decision", () => {
    const hits = DEMO_EXAMPLES.map((e) => e.text).filter(
      (t) => unasked(t, [delivery, transfer]) || unasked(t, [delivery]),
    );
    expect(hits).toEqual([]);
  });

  it.each(["ok?", "vale?", "bien?", "gracias?", "perfect?"])(
    "never acknowledges, or says yes, with a question: %j",
    (text) => {
      expect(acknowledgement(text)).toBeUndefined();
      expect(yesOrNo(text)).toBeUndefined();
    },
  );

  it("reads a yes with no question open only as one to ask about, and never a no", () => {
    for (const yes of ["sí", "ok", "dale", "yes", "d'acord", "oui"])
      expect(approvalUnasked(yes, [transfer])).toEqual({
        decision: "approve",
        picked: 0,
      });
    expect(approvalUnasked("yes", [delivery, transfer], true)).toEqual({
      unclear: "approve",
    });
    for (const text of [
      "no",
      "no, only this week",
      "no solo esta semana",
      "ok?",
      "solo dos piezas",
      "mejor una ración",
    ])
      expect(approvalUnasked(text, [transfer])).toBeUndefined();
  });
});
