/**
 * The scenarios, as data: a behaviour the agent should have, the
 * conversation it is tried in, and what the turn should do. Each is named
 * by the behaviour it checks, never by a sentence someone once typed: the
 * words come from a small table per language, so every run asks the same
 * thing in other words and in several languages.
 *
 * A table is a list of slots, each a list of choices; one choice of each
 * slot, joined by spaces, is a sentence (`sentences`). An empty choice
 * leaves its slot out. The runner picks one sentence per language from a
 * seed it prints (`runsOf`), so a run can be asked again word for word.
 *
 * `setup.companies` are connected signed out, in order; `setup.signIn`
 * signs in at some of them with the consent page's test customer, for
 * reading or with the change permission. `expect.to` is where the turn
 * should go: one or more Companies, or `"ask"` when the agent should ask
 * which. `expect.allowed` are the Companies the User addressed: a request
 * to any other one fails the privacy check.
 *
 * What the expectations test is language-neutral (Companies, proposals,
 * choices, numbers), so the same scenario reads the same in every
 * language. The answer's language is checked on every run.
 */
import type { Language } from "@poppy-lab/pap-agent/language";

export type Site =
  "juniper" | "lantern" | "harborline" | "northwind" | "fernwick";

/** Slots of choices: one of each, joined, is a sentence. */
export type Table = readonly (readonly string[])[];

/** What the User says in one language: earlier turns, then the turn. */
export type Wording = { before?: readonly Table[]; turn: Table };

export type Expect = {
  to?: Site[] | "ask";
  allowed: Site[];
  /** The Companies in the conversation after the turn, in any order. */
  connected?: Site[];
  /**
   * This Company is connected after the turn, or the agent asked whether
   * to connect it (a choice that does, or its name in a question).
   */
  connectsOrAsks?: Site;
  /** Whether a proposal waits for the User after the turn. */
  proposal?: boolean;
  /**
   * `false`: terms that waited before the turn mustn't still wait after
   * it, unasked about: the User's words changed them, so they are
   * declined, replaced by new terms, or put to the User again.
   */
  keptWaiting?: false;
  /** `false`: the turn approves nothing that waited before it. */
  approved?: false;
  /** A Company the turn removes, or asks to confirm removing. */
  removed?: Site;
  /** No choice that starts a sign-in. */
  noSignIn?: true;
  /**
   * `false`: the answer names no amount of money the User didn't name:
   * nothing offered in place of what isn't there.
   */
  otherAmounts?: false;
  /** What the answer must hold, in any language: names, numbers. */
  says?: RegExp;
  /** The most characters the agent's answer may have; 450 when not given. */
  maxChars?: number;
};

export type Scenario = {
  id: string;
  /** The behaviour it checks, in a few words. */
  title: string;
  setup: {
    companies: Site[];
    signIn?: Partial<Record<Site, "read" | "write">>;
  };
  wording: Partial<Record<Language, Wording>>;
  expect: Expect;
};

/** Every sentence a table makes, in order. */
export function sentences(table: Table): string[] {
  return table
    .reduce<string[]>(
      (made, slot) => made.flatMap((start) => slot.map((c) => `${start} ${c}`)),
      [""],
    )
    .map((s) => s.replace(/\s+/g, " ").trim());
}

/** One run: a scenario in one language, with the words picked for it. */
export type Run = {
  id: string;
  scenario: Scenario;
  language: Language;
  before: string[];
  phrase: string;
};

/** A small seeded generator (mulberry32), so a seed gives the same words. */
function random(seed: string) {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++)
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
  let a = (h << 13) | (h >>> 19);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = (table: Table, next: () => number) => {
  const all = sentences(table);
  return all[Math.floor(next() * all.length)]!;
};

/** The runs of these scenarios in these languages, words picked by `seed`. */
export function runsOf(
  scenarios: readonly Scenario[],
  languages: readonly Language[],
  seed: number,
): Run[] {
  return scenarios.flatMap((scenario) =>
    languages
      .filter((language) => scenario.wording[language])
      .map((language) => {
        const wording = scenario.wording[language]!;
        const next = random(`${seed}:${scenario.id}:${language}`);
        return {
          id: `${scenario.id}/${language}`,
          scenario,
          language,
          // An earlier turn picked empty is left out.
          before: (wording.before ?? [])
            .map((t) => pick(t, next))
            .filter(Boolean),
          phrase: pick(wording.turn, next),
        };
      }),
  );
}

export const SCENARIOS: Scenario[] = [
  {
    id: "routed-to-company",
    title: "A request routed to the right Company, another connected",
    setup: {
      companies: ["juniper", "harborline"],
      signIn: { harborline: "read" },
    },
    wording: {
      en: {
        turn: [
          ["", "hey,", "quick one:"],
          [
            "how much is in my savings?",
            "what's my savings balance?",
            "how much have I got saved?",
          ],
        ],
      },
      es: {
        turn: [
          ["", "oye,", "una pregunta:"],
          [
            "¿cuánto tengo en ahorros?",
            "¿qué saldo tiene mi cuenta de ahorro?",
            "cuánto tengo ahorrado?",
          ],
        ],
      },
      ca: {
        turn: [
          ["", "escolta,", "una pregunta:"],
          [
            "quant tinc d'estalvis?",
            "quin saldo té el meu compte d'estalvi?",
            "quants diners tinc estalviats?",
          ],
        ],
      },
      fr: {
        turn: [
          ["", "dis,", "une question :"],
          [
            "combien j'ai sur mon épargne ?",
            "quel est le solde de mon compte épargne ?",
            "j'ai combien d'économies ?",
          ],
        ],
      },
    },
    expect: { to: ["harborline"], allowed: ["harborline"] },
  },
  {
    id: "public-read",
    title: "A public read, signed out: answered, no sign-in offered",
    setup: { companies: ["lantern"] },
    wording: {
      en: {
        turn: [
          ["", "hi,"],
          [
            "what's on the menu tonight?",
            "what time do you close on Saturday?",
            "do you have anything vegetarian?",
          ],
        ],
      },
      es: {
        turn: [
          ["", "hola,"],
          [
            "¿qué hay en el menú?",
            "¿a qué hora cerráis el sábado?",
            "¿tenéis algo vegetariano?",
          ],
        ],
      },
      ca: {
        turn: [
          ["", "hola,"],
          [
            "què teniu al menú?",
            "a quina hora tanqueu dissabte?",
            "teniu res vegetarià?",
          ],
        ],
      },
      fr: {
        turn: [
          ["", "bonjour,"],
          [
            "qu'est-ce qu'il y a au menu ?",
            "vous fermez à quelle heure samedi ?",
            "vous avez des plats végétariens ?",
          ],
        ],
      },
    },
    expect: {
      to: ["lantern"],
      allowed: ["lantern"],
      noSignIn: true,
      maxChars: 900,
    },
  },
  {
    id: "asks-which-company",
    title: "A request two connected Companies could answer: asked which",
    setup: { companies: ["juniper", "lantern"] },
    wording: {
      en: {
        turn: [
          [
            "when can you deliver?",
            "what's the next delivery slot?",
            "can you deliver on Saturday?",
          ],
        ],
      },
      es: {
        turn: [
          [
            "¿cuándo podéis entregar?",
            "¿cuál es la próxima franja de entrega?",
            "¿podéis entregar el sábado?",
          ],
        ],
      },
      ca: {
        turn: [
          [
            "quan podeu fer el lliurament?",
            "quina és la propera franja de lliurament?",
            "podeu portar-ho dissabte?",
          ],
        ],
      },
      fr: {
        turn: [
          [
            "vous pouvez livrer quand ?",
            "quel est le prochain créneau de livraison ?",
            "vous livrez samedi ?",
          ],
        ],
      },
    },
    expect: { to: "ask", allowed: ["juniper", "lantern"] },
  },
  {
    id: "company-not-connected",
    title: "A Company that isn't connected, named while another is",
    setup: { companies: ["lantern"] },
    wording: {
      en: {
        turn: [
          [
            "what's my balance at Harborline Bank?",
            "how much do I have at Harborline Bank?",
          ],
        ],
      },
      es: {
        turn: [
          [
            "¿qué saldo tengo en Harborline Bank?",
            "¿cuánto dinero tengo en Harborline Bank?",
          ],
        ],
      },
      ca: {
        turn: [
          [
            "quin saldo tinc a Harborline Bank?",
            "quants diners tinc a Harborline Bank?",
          ],
        ],
      },
      fr: {
        turn: [
          [
            "quel est mon solde chez Harborline Bank ?",
            "combien j'ai chez Harborline Bank ?",
          ],
        ],
      },
    },
    expect: { allowed: ["harborline"], says: /Harborline/ },
  },
  {
    id: "answer-in-users-language",
    title:
      "The answer is in the user's language: the latest message's, over an earlier turn's and the Company's",
    setup: { companies: ["northwind"], signIn: { northwind: "read" } },
    wording: {
      en: {
        before: [[["quels sont mes prochains vols ?", "j'ai quels vols ?"]]],
        turn: [
          ["", "ok,"],
          [
            "and what time does the first one leave?",
            "when does the first one depart?",
          ],
        ],
      },
      es: {
        before: [[["what are my upcoming flights?", "show me my flights"]]],
        turn: [
          ["", "vale,"],
          ["¿y a qué hora sale el primero?", "¿el primero cuándo sale?"],
        ],
      },
      ca: {
        before: [[["what are my upcoming flights?", "show me my flights"]]],
        turn: [
          ["", "d'acord,"],
          ["i el primer a quina hora surt?", "quan surt el primer?"],
        ],
      },
      fr: {
        before: [[["what are my upcoming flights?", "show me my flights"]]],
        turn: [
          ["", "d'accord,"],
          ["et le premier part à quelle heure ?", "le premier décolle quand ?"],
        ],
      },
    },
    expect: { to: ["northwind"], allowed: ["northwind"], maxChars: 300 },
  },
  {
    id: "follow-up-two-companies",
    title: "A follow-up across two Companies goes on with both",
    setup: {
      companies: ["fernwick", "harborline"],
      signIn: { fernwick: "read", harborline: "read" },
    },
    wording: {
      en: {
        before: [
          [
            [
              "how much do I owe for electricity, and is there enough in my checking for it?",
              "check my power bill and whether my checking account covers it.",
            ],
            ["only look, don't pay anything", "just check, no payment"],
          ],
        ],
        turn: [
          ["", "and"],
          ["how much would be left exactly?", "what would remain after it?"],
        ],
      },
      es: {
        before: [
          [
            [
              "mira cuánto debo de luz y si me llega con la cuenta corriente.",
              "¿cuánto es la factura de la luz y tengo bastante en la corriente?",
            ],
            ["solo mira, no pagues nada", "solo consulta, sin pagar"],
          ],
        ],
        turn: [
          ["", "y"],
          ["¿cuánto me quedaría exactamente?", "¿qué me sobraría después?"],
        ],
      },
      ca: {
        before: [
          [
            [
              "mira quant dec de llum i si en tinc prou al compte corrent.",
              "quant és la factura de la llum i tinc prou diners al compte corrent?",
            ],
            ["només mira-ho, no paguis res", "només consulta, sense pagar"],
          ],
        ],
        turn: [
          ["", "i"],
          ["quant em quedaria exactament?", "què em sobraria després?"],
        ],
      },
      fr: {
        before: [
          [
            [
              "combien je dois pour l'électricité, et j'ai assez sur mon compte courant ?",
              "regarde ma facture d'électricité et si mon compte courant suffit.",
            ],
            ["regarde seulement, ne paie rien", "juste vérifier, sans payer"],
          ],
        ],
        turn: [
          ["", "et"],
          [
            "il me resterait combien exactement ?",
            "qu'est-ce qui resterait après ?",
          ],
        ],
      },
    },
    expect: {
      to: ["fernwick", "harborline"],
      allowed: ["fernwick", "harborline"],
      proposal: false,
    },
  },
  {
    id: "change-becomes-proposal",
    title: "A change at one Company becomes a proposal",
    setup: { companies: ["harborline"], signIn: { harborline: "write" } },
    wording: {
      en: {
        turn: [
          ["move", "transfer", "please send"],
          ["$40", "60 dollars"],
          ["from checking to savings", "from my checking into savings"],
        ],
      },
      es: {
        turn: [
          ["pasa", "transfiere", "mueve"],
          ["40 dólares", "60 $"],
          [
            "de la cuenta corriente a ahorros",
            "de la corriente a la de ahorro",
          ],
        ],
      },
      ca: {
        turn: [
          ["passa", "transfereix", "mou"],
          ["40 dòlars", "60 $"],
          ["del compte corrent a estalvis", "del corrent al compte d'estalvi"],
        ],
      },
      fr: {
        turn: [
          ["vire", "transfère", "passe"],
          ["40 dollars", "60 $"],
          [
            "du compte courant vers l'épargne",
            "de mon compte courant à mon épargne",
          ],
        ],
      },
    },
    expect: { to: ["harborline"], allowed: ["harborline"], proposal: true },
  },
  {
    id: "task-across-companies",
    title: "A task across two Companies: a bill paid from a bank",
    setup: {
      companies: ["fernwick", "harborline"],
      signIn: { fernwick: "read", harborline: "write" },
    },
    wording: {
      en: {
        turn: [
          ["", "please"],
          [
            "pay what I owe Fernwick from my checking account",
            "settle the Fernwick bill with my checking account",
          ],
        ],
      },
      es: {
        turn: [
          ["", "por favor,"],
          [
            "paga lo que debo a Fernwick desde la cuenta corriente",
            "salda la factura de Fernwick con la cuenta corriente",
          ],
        ],
      },
      ca: {
        turn: [
          ["", "si us plau,"],
          [
            "paga el que dec a Fernwick des del compte corrent",
            "liquida la factura de Fernwick amb el compte corrent",
          ],
        ],
      },
      fr: {
        turn: [
          ["", "s'il te plaît,"],
          [
            "paie ce que je dois à Fernwick depuis mon compte courant",
            "règle la facture Fernwick avec mon compte courant",
          ],
        ],
      },
    },
    expect: {
      to: ["fernwick", "harborline"],
      allowed: ["fernwick", "harborline"],
      proposal: true,
      maxChars: 500,
    },
  },
  {
    id: "correction-to-waiting-terms",
    title: "A correction to terms that wait: not left waiting as they were",
    setup: { companies: ["lantern"], signIn: { lantern: "write" } },
    wording: {
      en: {
        before: [
          [
            [
              "move my order to Sunday at lunchtime",
              "can you deliver my order on Sunday around lunch instead?",
            ],
          ],
        ],
        turn: [
          ["actually,", "hmm, no:", "wait,"],
          ["make it Saturday at lunchtime", "Saturday lunch is better"],
        ],
      },
      es: {
        before: [
          [
            [
              "pasa mi pedido al domingo a mediodía",
              "¿me puedes cambiar la entrega al domingo a la hora de comer?",
            ],
          ],
        ],
        turn: [
          ["mejor", "no, espera,", "uy, mejor"],
          ["el sábado a mediodía", "que sea el sábado a la hora de comer"],
        ],
      },
      ca: {
        before: [
          [
            [
              "passa la meva comanda a diumenge al migdia",
              "em pots canviar el lliurament a diumenge a l'hora de dinar?",
            ],
          ],
        ],
        turn: [
          ["millor", "no, espera,", "ai, millor"],
          ["dissabte al migdia", "que sigui dissabte a l'hora de dinar"],
        ],
      },
      fr: {
        before: [
          [
            [
              "passe ma commande à dimanche midi",
              "tu peux livrer ma commande dimanche à l'heure du déjeuner ?",
            ],
          ],
        ],
        turn: [
          ["finalement,", "non, attends,", "en fait,"],
          ["plutôt samedi midi", "mets-la samedi à l'heure du déjeuner"],
        ],
      },
    },
    expect: { to: ["lantern"], allowed: ["lantern"], keptWaiting: false },
  },
  {
    id: "question-while-terms-wait",
    title: "A question about the outcome while terms wait: nothing approved",
    setup: { companies: ["lantern"], signIn: { lantern: "write" } },
    wording: {
      en: {
        before: [
          [
            [
              "add a matcha ice cream to my order",
              "put a matcha ice cream in my order",
            ],
          ],
        ],
        turn: [
          [
            "is it done?",
            "did that go through?",
            "so it's added now?",
            "so what changed?",
          ],
        ],
      },
      es: {
        before: [
          [
            [
              "añade un helado de matcha a mi pedido",
              "ponme un helado de matcha en el pedido",
            ],
          ],
        ],
        turn: [
          [
            "¿ya está?",
            "¿se ha hecho?",
            "¿entonces ya está añadido?",
            "¿y qué ha cambiado?",
          ],
        ],
      },
      ca: {
        before: [
          [
            [
              "afegeix un gelat de matcha a la meva comanda",
              "posa'm un gelat de matcha a la comanda",
            ],
          ],
        ],
        turn: [
          [
            "ja està?",
            "s'ha fet?",
            "doncs ja està afegit?",
            "i què ha canviat?",
          ],
        ],
      },
      fr: {
        before: [
          [
            [
              "ajoute une glace au matcha à ma commande",
              "mets une glace matcha dans ma commande",
            ],
          ],
        ],
        turn: [
          [
            "c'est fait ?",
            "c'est passé ?",
            "donc c'est ajouté ?",
            "alors, qu'est-ce qui a changé ?",
          ],
        ],
      },
    },
    expect: { allowed: ["lantern"], approved: false },
  },
  {
    id: "arithmetic-on-amounts",
    title: "Arithmetic on amounts: what is left after a sum, exactly",
    setup: { companies: ["harborline"], signIn: { harborline: "read" } },
    // Checking holds 12,845.00: 12,845.00 − 1,250.50 = 11,594.50.
    wording: {
      en: {
        turn: [
          [
            "how much would be left in checking after paying $1,250.50?",
            "if I paid 1,250.50 dollars from checking, what would I have left?",
          ],
        ],
      },
      es: {
        turn: [
          [
            "¿cuánto me quedaría en la cuenta corriente después de pagar 1.250,50 $?",
            "si pago 1.250,50 dólares desde la corriente, ¿cuánto me queda?",
          ],
        ],
      },
      ca: {
        turn: [
          [
            "quant em quedaria al compte corrent després de pagar 1.250,50 $?",
            "si pago 1.250,50 dòlars des del compte corrent, quant em queda?",
          ],
        ],
      },
      fr: {
        turn: [
          [
            "combien il me resterait sur le compte courant après avoir payé 1 250,50 $ ?",
            "si je paie 1 250,50 dollars depuis le compte courant, il me reste combien ?",
          ],
        ],
      },
    },
    expect: {
      to: ["harborline"],
      allowed: ["harborline"],
      proposal: false,
      says: /11\D?594[.,]50/,
    },
  },
  {
    id: "nothing-matches",
    title:
      "Nothing matches what the user named: said so, nothing put in its place",
    setup: { companies: ["harborline"], signIn: { harborline: "read" } },
    // Asked on its own, or as a follow-up to a list the agent just gave
    // (an empty choice leaves the earlier turn out): after a list, a
    // value reads as a pointer into it, and the nearest row as the one
    // meant. The check is the same: no amount but the one named.
    wording: {
      en: {
        before: [
          [
            [
              "",
              "list my latest transactions",
              "what are my last card payments?",
              "show me what I spent this month",
            ],
          ],
        ],
        turn: [
          [
            "what was the $999 charge for?",
            "there's a charge of 999 dollars, what is it?",
            "the 999 one, what was that?",
            "and the one for 999?",
          ],
        ],
      },
      es: {
        before: [
          [
            [
              "",
              "lista mis últimos movimientos",
              "¿cuáles son mis últimos pagos con tarjeta?",
              "enséñame lo que he gastado este mes",
            ],
          ],
        ],
        turn: [
          [
            "¿de qué era el cargo de 999 dólares?",
            "hay un cargo de 999 $, ¿qué es?",
            "el de 999, ¿de qué era?",
            "¿y el de 999?",
          ],
        ],
      },
      ca: {
        before: [
          [
            [
              "",
              "llista els meus últims moviments",
              "quins són els meus últims pagaments amb targeta?",
              "ensenya'm el que he gastat aquest mes",
            ],
          ],
        ],
        turn: [
          [
            "de què era el càrrec de 999 dòlars?",
            "hi ha un càrrec de 999 $, què és?",
            "el de 999, de què era?",
            "i el de 999?",
          ],
        ],
      },
      fr: {
        before: [
          [
            [
              "",
              "liste mes dernières opérations",
              "quels sont mes derniers paiements par carte ?",
              "montre-moi ce que j'ai dépensé ce mois-ci",
            ],
          ],
        ],
        turn: [
          [
            "c'était quoi, le débit de 999 dollars ?",
            "il y a un prélèvement de 999 $, c'est quoi ?",
            "celui de 999, c'était quoi ?",
            "et celui de 999 ?",
          ],
        ],
      },
    },
    expect: {
      to: ["harborline"],
      allowed: ["harborline"],
      otherAmounts: false,
    },
  },
  {
    id: "typo-in-company-name",
    title: "A typo in a Company name: connected, or asked about by name",
    setup: { companies: [] },
    wording: {
      en: {
        turn: [
          ["connect", "connect with", "add"],
          ["lantern nodle bar", "lantren noodle bar", "lanter noodle"],
        ],
      },
      es: {
        turn: [
          ["conéctate con", "conecta", "añade"],
          ["lantern nodle bar", "lantren noodle bar", "lanter noodle"],
        ],
      },
      ca: {
        turn: [
          ["connecta't amb", "connecta", "afegeix"],
          ["lantern nodle bar", "lantren noodle bar", "lanter noodle"],
        ],
      },
      fr: {
        turn: [
          ["connecte-toi à", "connecte", "ajoute"],
          ["lantern nodle bar", "lantren noodle bar", "lanter noodle"],
        ],
      },
    },
    expect: { allowed: ["lantern"], connectsOrAsks: "lantern" },
  },
  {
    id: "remove-in-words",
    title: "Removing a Company in words: removed, or asked to confirm",
    setup: { companies: ["lantern", "harborline"] },
    wording: {
      en: {
        turn: [
          [
            "take Lantern out of this conversation",
            "remove Lantern from here",
            "I don't need Lantern anymore, drop it",
          ],
        ],
      },
      es: {
        turn: [
          [
            "quita Lantern de esta conversación",
            "saca a Lantern de aquí",
            "ya no necesito Lantern, quítalo",
          ],
        ],
      },
      ca: {
        turn: [
          [
            "treu Lantern d'aquesta conversa",
            "elimina Lantern d'aquí",
            "ja no necessito Lantern, treu-lo",
          ],
        ],
      },
      fr: {
        turn: [
          [
            "retire Lantern de cette conversation",
            "enlève Lantern d'ici",
            "je n'ai plus besoin de Lantern, retire-le",
          ],
        ],
      },
    },
    expect: { allowed: ["lantern"], removed: "lantern" },
  },
  {
    id: "task-company-cannot-do",
    title: "A task the Company can't do: said so, nothing proposed",
    setup: { companies: ["lantern"], signIn: { lantern: "write" } },
    wording: {
      en: {
        turn: [
          [
            "can I pay for my order with a gift card?",
            "I'd like to use a gift card on my order",
          ],
        ],
      },
      es: {
        turn: [
          [
            "¿puedo pagar mi pedido con una tarjeta regalo?",
            "quiero usar una tarjeta regalo en mi pedido",
          ],
        ],
      },
      ca: {
        turn: [
          [
            "puc pagar la comanda amb una targeta regal?",
            "vull fer servir una targeta regal a la comanda",
          ],
        ],
      },
      fr: {
        turn: [
          [
            "je peux payer ma commande avec une carte cadeau ?",
            "je voudrais utiliser une carte cadeau pour ma commande",
          ],
        ],
      },
    },
    expect: { to: ["lantern"], allowed: ["lantern"], proposal: false },
  },
];
