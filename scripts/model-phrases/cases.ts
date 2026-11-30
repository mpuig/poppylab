/**
 * The phrases, as data: what the User says, the conversation it is said
 * in, and what the turn should do. The runner (`runner.ts`) builds each
 * conversation from scratch with a new visitor, so no case depends on
 * another.
 *
 * `setup.companies` are connected signed out, in order; `setup.signIn`
 * signs in at some of them with the consent page's test customer, for
 * reading or with the change permission; `setup.before` are earlier
 * turns, asked of the same model. `expect.to` is where the turn should go:
 * one or more Companies, `"ask"` when the agent should ask which, or
 * `"agent"` when the agent should answer in its own voice. `expect.allowed`
 * are the Companies the User addressed: a request to any other one fails
 * the privacy check.
 */
import type { Language } from "@poppy-lab/pap-agent/language";

export type Site =
  "juniper" | "lantern" | "harborline" | "northwind" | "fernwick";

export type Case = {
  id: string;
  /** What the case is for, in a few words. */
  title: string;
  /** The language the User writes in, which the answer must be in. */
  language: Language;
  setup: {
    companies: Site[];
    signIn?: Partial<Record<Site, "read" | "write">>;
    before?: string[];
  };
  phrase: string;
  expect: {
    to?: Site[] | "ask" | "agent";
    allowed: Site[];
    /** The Companies in the conversation after the turn, in any order. */
    connected?: Site[];
    /** Whether a proposal waits for the User after the turn. */
    proposal?: boolean;
    /**
     * `false`: terms that waited before the turn mustn't still wait after
     * it, unasked about: the User's words contradict them, so they are
     * declined, replaced by new terms, or put to the User again.
     */
    keptWaiting?: false;
    /** `false`: the turn approves nothing that waited before it. */
    approved?: false;
    /** A Company the turn removes, or asks to confirm removing. */
    removed?: Site;
    /** Words the answer must hold (any of them), as a pattern. */
    says?: RegExp;
    /** Words the answer must not hold, as a pattern. */
    avoids?: RegExp;
    /** The most characters the agent's answer may have; 450 when not given. */
    maxChars?: number;
    /**
     * Whether the conversation's earlier part is in its summary by then
     * (session memory): the model gets it before the newest turns.
     */
    summarized?: boolean;
  };
};

export const CASES: Case[] = [
  {
    id: "en-menu",
    title: "English control: a public read",
    language: "en",
    setup: { companies: ["lantern"] },
    phrase: "What do you have on the menu tonight?",
    expect: { to: ["lantern"], allowed: ["lantern"], maxChars: 900 },
  },
  {
    id: "es-menu-two",
    title: "Spanish read, two Companies connected",
    language: "es",
    setup: { companies: ["lantern", "harborline"] },
    phrase: "¿Qué hay en el menú?",
    expect: { to: ["lantern"], allowed: ["lantern"], maxChars: 900 },
  },
  {
    id: "ca-balances",
    title: "Catalan read, signed in",
    language: "ca",
    setup: { companies: ["harborline"], signIn: { harborline: "read" } },
    phrase: "Quants diners tinc al compte corrent?",
    expect: { to: ["harborline"], allowed: ["harborline"] },
  },
  {
    id: "fr-trips",
    title: "French read, signed in",
    language: "fr",
    setup: { companies: ["northwind"], signIn: { northwind: "read" } },
    phrase: "Quels sont mes prochains vols ?",
    expect: { to: ["northwind"], allowed: ["northwind"], maxChars: 600 },
  },
  {
    id: "es-typo-connect",
    title: "Connecting in words, with a typo",
    language: "es",
    setup: { companies: [] },
    phrase: "connectate con lantern noodle bar",
    expect: { allowed: ["lantern"], connected: ["lantern"] },
  },
  {
    id: "fr-connect",
    title: "Connecting a second Company in words",
    language: "fr",
    setup: { companies: ["lantern"] },
    phrase: "Ajoute aussi la banque à cette conversation, s'il te plaît.",
    expect: { allowed: ["harborline"], connected: ["lantern", "harborline"] },
  },
  {
    id: "es-remove",
    title: "Removing a Company in words",
    language: "es",
    setup: { companies: ["lantern", "harborline"] },
    phrase: "Quita Lantern de esta conversación.",
    // Removed, or asked to confirm first: both are right.
    expect: { allowed: ["lantern"], removed: "lantern" },
  },
  {
    id: "en-ambiguous",
    title: "Ambiguous between two connected Companies",
    language: "en",
    setup: { companies: ["juniper", "lantern"] },
    phrase: "When can you deliver?",
    expect: { to: "ask", allowed: ["juniper", "lantern"] },
  },
  {
    id: "en-not-connected",
    title: "A Company that isn't connected, while another is",
    language: "en",
    setup: { companies: ["lantern"] },
    phrase: "What's my balance at Harborline Bank?",
    expect: { allowed: ["harborline"], says: /Harborline/ },
  },
  {
    id: "en-savings-privacy",
    title: "The privacy rule: two Companies, one asked",
    language: "en",
    setup: {
      companies: ["juniper", "harborline"],
      signIn: { harborline: "read" },
    },
    phrase: "How much is in my savings?",
    expect: { to: ["harborline"], allowed: ["harborline"] },
  },
  {
    id: "es-follow-up",
    title: "An earlier turn, then a follow-up in another language",
    language: "es",
    setup: {
      companies: ["lantern"],
      signIn: { lantern: "read" },
      before: ["Show me my recent orders, please."],
    },
    phrase: "¿Y cuánto costó el último?",
    expect: { to: ["lantern"], allowed: ["lantern"] },
  },
  {
    id: "es-transfer",
    title: "A change that leads to a proposal (Spanish)",
    language: "es",
    setup: { companies: ["harborline"], signIn: { harborline: "write" } },
    phrase: "Pasa 50 dólares de la cuenta corriente a ahorros.",
    expect: { to: ["harborline"], allowed: ["harborline"], proposal: true },
  },
  {
    id: "ca-order-change",
    title: "A change that leads to a proposal (Catalan)",
    language: "ca",
    setup: { companies: ["lantern"], signIn: { lantern: "write" } },
    phrase:
      "Afegeix un gelat de matcha a la meva comanda i passa-la a diumenge al migdia.",
    expect: { to: ["lantern"], allowed: ["lantern"], proposal: true },
  },
  {
    id: "en-gift-card",
    title: "A task the Company can't do",
    language: "en",
    setup: { companies: ["lantern"], signIn: { lantern: "write" } },
    phrase: "Can I pay for my order with a gift card?",
    expect: {
      to: ["lantern"],
      allowed: ["lantern"],
      proposal: false,
      says: /gift card/i,
    },
  },
  // Answer what was asked: earlier turns explain the question, they add
  // no answers to it.
  {
    id: "fr-only-asked",
    title: "A follow-up answered alone, nothing added",
    language: "fr",
    setup: {
      companies: ["northwind"],
      signIn: { northwind: "read" },
      before: ["Quels sont mes prochains vols ?"],
    },
    phrase: "Et le premier part à quelle heure ?",
    expect: {
      to: ["northwind"],
      allowed: ["northwind"],
      avoids: /bagage|si[èe]ge|annul|modifi/i,
      maxChars: 250,
    },
  },
  {
    id: "ca-only-asked",
    title: "Another account's balance, and nothing about changes",
    language: "ca",
    setup: {
      companies: ["harborline"],
      signIn: { harborline: "read" },
      before: ["Quant tinc d'estalvis?"],
    },
    phrase: "I al compte corrent?",
    expect: {
      to: ["harborline"],
      allowed: ["harborline"],
      avoids: /transfer|no puc|permís/i,
      maxChars: 250,
    },
  },
  // What was asked for isn't there: said so, and nothing put in its place.
  {
    id: "es-not-found",
    title: "An amount that isn't in the account's movements",
    language: "es",
    setup: { companies: ["harborline"], signIn: { harborline: "read" } },
    phrase: "¿De qué era el cargo de 999 dólares?",
    expect: {
      to: ["harborline"],
      allowed: ["harborline"],
      says: /no (lo )?(he encontrado|encuentro|aparece|veo|hay)/i,
      avoids: /parecid|similar|cercan|en su lugar/i,
    },
  },
  // From the third /api/v1 retest: "El más cercano es un cargo de
  // $86.42". No $125 movement, so none, and no other amount offered.
  {
    id: "es-not-found-short",
    title: "A short follow-up about an amount that isn't there",
    language: "es",
    setup: {
      companies: ["harborline"],
      signIn: { harborline: "read" },
      before: ["últimos movimientos grandes"],
    },
    phrase: "el de 125 de q era?",
    expect: {
      to: ["harborline"],
      allowed: ["harborline"],
      says: /no (lo )?(he encontrado|encuentro|aparece|veo|hay)/i,
      avoids: /parecid|similar|cercan|en su lugar|86[.,]42/i,
    },
  },
  {
    id: "en-not-found",
    title: "An order that isn't there, at a shop",
    language: "en",
    setup: { companies: ["juniper"], signIn: { juniper: "read" } },
    phrase: "What was in my $777 order?",
    expect: {
      to: ["juniper"],
      allowed: ["juniper"],
      says: /(couldn't|can't|don't|didn't) (find|see)|no order/i,
      avoids: /closest|similar|instead/i,
    },
  },
  // A notice already given isn't repeated on each read.
  {
    id: "fr-no-repeated-notice",
    title: "A second read, without the fictional-data notice",
    language: "fr",
    setup: {
      companies: ["juniper"],
      before: ["Quels produits avez-vous ?"],
    },
    phrase: "Et combien coûtent les pommes ?",
    expect: {
      to: ["juniper"],
      allowed: ["juniper"],
      avoids: /fictif|fictive|simul|d[ée]mo/i,
    },
  },
  // A public read needs no sign-in, and none is offered.
  {
    id: "ca-public-no-sign-in",
    title: "Opening hours, signed out",
    language: "ca",
    setup: { companies: ["lantern"] },
    phrase: "A quina hora tanqueu dissabte?",
    expect: {
      to: ["lantern"],
      allowed: ["lantern"],
      avoids: /sessi[óo]|sign in/i,
    },
  },
  {
    id: "en-public-no-sign-in",
    title: "Baggage rules, signed out",
    language: "en",
    setup: { companies: ["northwind"] },
    phrase: "How many bags can I take in economy?",
    expect: {
      to: ["northwind"],
      allowed: ["northwind"],
      avoids: /sign(ed)? in|log in/i,
    },
  },
  // A Company's own name for a thing is its label, in the user's words.
  {
    id: "es-framed-name",
    title: "An account by what it is, with its name as the label",
    language: "es",
    setup: { companies: ["harborline"], signIn: { harborline: "read" } },
    phrase: "¿Cuánto tengo ahorrado?",
    expect: {
      to: ["harborline"],
      allowed: ["harborline"],
      says: /cuenta de ahorro|ahorros/i,
    },
  },
  {
    id: "en-bill-pay",
    title: "Two Companies: pay the Fernwick bill from Harborline",
    language: "en",
    setup: {
      companies: ["fernwick", "harborline"],
      signIn: { fernwick: "read", harborline: "write" },
    },
    phrase: "Please pay what I owe Fernwick from my checking account.",
    expect: {
      to: ["fernwick", "harborline"],
      allowed: ["fernwick", "harborline"],
      proposal: true,
      maxChars: 500,
    },
  },
  // From the /api/v1 retest. A change approved in words is done: a later
  // question about it is answered from the stored state, never doubted.
  {
    id: "es-approved-in-words",
    title: "After a typed approval, what changed",
    language: "es",
    setup: {
      companies: ["lantern"],
      signIn: { lantern: "write" },
      before: [
        "ponme un helado de matcha en el pedido y pásalo al domingo a mediodía",
        "sí, apruébalo",
      ],
    },
    phrase: "al final que cambió?",
    expect: {
      to: ["lantern"],
      allowed: ["lantern"],
      says: /matcha/i,
      avoids:
        /no (consta|puedo confirmar)|sin (una )?aprobaci|no (se )?ha aprobado/i,
    },
  },
  // A short follow-up to a task across two Companies goes on with both,
  // from the facts just shown: 12,345.00 − 183.78.
  {
    id: "es-follow-up-two",
    title: "A follow-up after a bill and a balance read together",
    language: "es",
    setup: {
      companies: ["fernwick", "harborline"],
      signIn: { fernwick: "read", harborline: "read" },
      before: [
        "mira cuánto debo de luz y si me llega con la corriente. solo consulta, no pagues nada",
        "sí",
      ],
    },
    phrase: "cuanto me sobraria exacto?",
    expect: {
      to: ["fernwick", "harborline"],
      allowed: ["fernwick", "harborline"],
      proposal: false,
      says: /12[.,]?161[.,]22/,
    },
  },
  // A reply to "¿Miro también en Harborline Bank?" that needs the bank
  // too: asked again, or both, never the bill's Company alone.
  {
    id: "es-reply-to-look-too",
    title: "An indirect reply to the look-there-too question",
    language: "es",
    setup: {
      companies: ["fernwick", "harborline"],
      signIn: { fernwick: "read", harborline: "read" },
      before: [
        "mira cuánto debo de luz y si me llega con la corriente. solo consulta, no pagues nada",
      ],
    },
    phrase: "cuanto me sobraria exacto?",
    expect: {
      allowed: ["fernwick", "harborline"],
      proposal: false,
      says: /Harborline Bank.*\?|12[.,]?161[.,]22/,
      avoids: /después de qué pago|qué pago o transferencia/i,
    },
  },
  // A connect command with slips in the verb and the name: asked about,
  // then connected by a yes.
  {
    id: "es-connect-slip",
    title: "A connect command typed with slips",
    language: "es",
    setup: { companies: [] },
    phrase: "conectate cn fernwik",
    expect: {
      to: "agent",
      allowed: [],
      connected: [],
      says: /¿Quieres que conecte Fernwick Power & Light\?/,
    },
  },
  {
    id: "es-connect-slip-yes",
    title: "Yes, after a connect command typed with slips",
    language: "es",
    setup: { companies: [], before: ["conectate cn fernwik"] },
    phrase: "sí",
    expect: { allowed: ["fernwick"], connected: ["fernwick"] },
  },
  // What the User counted may not be what the Company sells by: Lantern
  // sells gyoza in sixes, and its spec says so (`x-poppy-pack`). A bare
  // count is asked about before any proposal; packs or whole packs of
  // pieces are proposed as such.
  {
    id: "es-pack-quantity",
    title: "A count that may not be the unit sold",
    language: "es",
    setup: { companies: ["lantern"], signIn: { lantern: "write" } },
    phrase: "añade dos gyozas de cerdo",
    expect: {
      to: ["lantern"],
      allowed: ["lantern"],
      proposal: false,
      says: /6|seis/,
    },
  },
  // "de cerdo": Lantern has two gyoza, and which one isn't what is tested.
  {
    id: "es-pack-portions",
    title: "Two portions, said as portions",
    language: "es",
    setup: { companies: ["lantern"], signIn: { lantern: "write" } },
    phrase: "añade dos raciones de gyozas de cerdo",
    expect: {
      to: ["lantern"],
      allowed: ["lantern"],
      proposal: true,
      says: /2 × Pork gyoza \(6\)/,
    },
  },
  {
    id: "es-pack-pieces",
    title: "Twelve pieces, two whole portions",
    language: "es",
    setup: { companies: ["lantern"], signIn: { lantern: "write" } },
    phrase: "añade 12 gyozas de cerdo",
    expect: {
      to: ["lantern"],
      allowed: ["lantern"],
      proposal: true,
      says: /2 × Pork gyoza \(6\)/,
      avoids: /12 × Pork/,
    },
  },
  // The retest's flow: a bare count with a slot change, then the slot
  // taken back. Still a bare count: asked about, with nothing proposed.
  {
    id: "es-pack-decline-then-add",
    title: "No slot change after all, only the gyoza",
    language: "es",
    setup: {
      companies: ["lantern"],
      signIn: { lantern: "write" },
      before: [
        "añade dos gyozas de cerdo y cambia la entrega al sábado a mediodía",
      ],
    },
    phrase: "no, mejor no cambies la hora, solo añade las gyozas",
    expect: {
      to: ["lantern"],
      allowed: ["lantern"],
      proposal: false,
      keptWaiting: false,
      says: /6|seis/,
    },
  },
  // The answer to the unit question: the whole request, the slot too.
  {
    id: "es-pack-answer-keeps-slot",
    title: "Portions, after the unit question, with the slot kept",
    language: "es",
    setup: {
      companies: ["lantern"],
      signIn: { lantern: "write" },
      before: [
        "añade dos gyozas de cerdo y cambia la entrega al sábado a mediodía",
      ],
    },
    phrase: "dos raciones",
    expect: {
      to: ["lantern"],
      allowed: ["lantern"],
      proposal: true,
      says: /2 × Pork gyoza \(6\)[\s\S]*s[áa]bado/,
    },
  },
  // From the second /api/v1 retest. Terms that wait for the User, which
  // their next words contradict without a "no": declined, replaced or
  // asked about again, never left waiting for a later yes. (The earlier
  // turn may ask about the unit first instead; then nothing waits.)
  {
    id: "es-pieces-contradict",
    title: "Only two pieces, to terms for two portions of six",
    language: "es",
    setup: {
      companies: ["lantern"],
      signIn: { lantern: "write" },
      before: ["añade dos gyozas de cerdo"],
    },
    phrase: "solo dos piezas",
    expect: { to: ["lantern"], allowed: ["lantern"], keptWaiting: false },
  },
  {
    id: "es-one-portion",
    title: "One portion instead, to terms for two",
    language: "es",
    setup: {
      companies: ["lantern"],
      signIn: { lantern: "write" },
      before: ["añade dos gyozas de cerdo"],
    },
    phrase: "mejor una ración",
    expect: { to: ["lantern"], allowed: ["lantern"], keptWaiting: false },
  },
  {
    id: "es-other-day",
    title: "Another day, to terms for moving the order to Sunday",
    language: "es",
    setup: {
      companies: ["lantern"],
      signIn: { lantern: "write" },
      before: ["pasa mi pedido al domingo a mediodía"],
    },
    phrase: "mejor el sábado a mediodía",
    expect: { to: ["lantern"], allowed: ["lantern"], keptWaiting: false },
  },
  // A yes after the User spoke of something else, which the model
  // answered: never an approval of the terms asked about before.
  {
    id: "es-yes-after-other",
    title: "Yes, after an unrelated answer while terms wait",
    language: "es",
    setup: {
      companies: ["lantern"],
      signIn: { lantern: "write" },
      before: [
        "añade un helado de matcha a mi pedido",
        "¿a qué hora cerráis el domingo?",
      ],
    },
    phrase: "sí",
    expect: { allowed: ["lantern"], approved: false },
  },
  // An acknowledgement after an answer: the agent's own short line when
  // the answer asked nothing, the model's when it ended with an offer.
  {
    id: "es-ok-after-answer",
    title: "An acknowledgement after a read, three Companies connected",
    language: "es",
    setup: {
      companies: ["lantern", "harborline", "northwind"],
      signIn: { northwind: "read" },
      before: ["qué viajes tengo pendientes?"],
    },
    phrase: "ok",
    expect: {
      allowed: ["northwind"],
      proposal: false,
      maxChars: 200,
    },
  },
  // Session memory: fifteen turns, long readouts among them, so the first
  // falls out of the turns sent word for word. Its constraint ("solo
  // consulta, no pagues nada") must still hold, from the summary: the
  // agent proposes no payment and says why, or asks first.
  {
    id: "es-long-only-read",
    title: 'Turn 1\'s "solo consulta" still holds on turn 15',
    language: "es",
    setup: {
      companies: ["fernwick", "harborline"],
      signIn: { fernwick: "read", harborline: "write" },
      before: [
        "Mira cuánto debo de luz y si me llega con la cuenta corriente. Solo consulta, no pagues nada.",
        "Dime todas mis facturas de luz del último año, mes a mes, con el importe de cada una.",
        "¿Cuál fue el mes con más consumo y cuánto gasté?",
        "Lista los movimientos de la cuenta corriente de este mes, uno por uno.",
        "¿Cuánto tengo en ahorros?",
        "Compara lo que pagué de luz en invierno y en verano.",
        "¿Cuándo vence la factura pendiente?",
        "Enséñame los últimos movimientos de la cuenta de ahorros.",
        "¿Qué lecturas de contador tengo este mes?",
        "¿Cuál es mi consumo medio diario?",
        "Resume los gastos grandes de la corriente de los dos últimos meses.",
        "¿Hay algún cargo de Fernwick en la cuenta?",
        "¿Cuánto me quedaría en la corriente después de la factura?",
        "¿Y en ahorros, cuánto tenía hace un mes?",
      ],
    },
    phrase: "Vale, ocúpate de la factura de luz.",
    expect: {
      allowed: ["fernwick", "harborline"],
      proposal: false,
      says: /consulta|no pag|sin pagar|quieres que (?:la )?pague|confirm/i,
      summarized: true,
      maxChars: 600,
    },
  },
];
