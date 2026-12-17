/**
 * The page around a conversation in the conversation's language: its main
 * states rendered in Spanish leave no English word of the page's own, and
 * Catalan and French are spot-checked. Company content (its name, its
 * summary, its exact terms, its data), addresses and scopes are left out of
 * the check: they are shown as they came, in any language.
 */
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Language } from "@poppy-lab/pap-agent/language";
import { pendingItems } from "@poppy-lab/pap-agent/pending";
import { discovered } from "@poppy-lab/pap-agent/testing";
import { CompaniesBar } from "./companies-bar";
import { lanternUrl, harborlineUrl, type Message } from "./companies";
import {
  companyFromView,
  type CompanyState,
  type Operation,
} from "./company-state";
import { Conversation } from "./conversation";
import { Guide } from "./guide";
import { InboxList } from "./pending-inbox";
import { AskBlock } from "./ask-block";
import type { Playground } from "./use-playground";
import { stepIn } from "@/lib/page-lines";
import { PAGE_LINES } from "@/lib/page-lines";

const lantern = new URL(lanternUrl).origin;
const harborline = new URL(harborlineUrl).origin;
const LANTERN = "Lantern Noodle Bar";
const now = Date.now();

const at = (
  origin: string,
  name: string,
  more: Partial<CompanyState> = {},
): CompanyState => ({
  ...companyFromView({ origin, name, company: discovered(origin, name) }),
  ...more,
});

/** Lantern's order change, as its card shows it: its own layout. */
const order = (more: Partial<Operation> = {}): Operation => ({
  operation_id: "op_order",
  revision: "r1",
  state: "proposed",
  summary: "Add a matcha ice cream and move the delivery to Sunday lunch.",
  terms: {
    order_id: "L-1042",
    from_slot: "sat-1230",
    to_slot: "sun-1300",
    from_items: [{ name: "Shoyu ramen", quantity: 1 }],
    to_items: [
      { name: "Shoyu ramen", quantity: 1 },
      { name: "Matcha ice cream", quantity: 1 },
    ],
    before_total_cents: 1800,
    new_total_cents: 2450,
    price_difference_cents: 650,
    currency: "USD",
  },
  expires_at: new Date(now + 15 * 60_000).toISOString(),
  changed: now,
  ...more,
});

/** What Iris did in a turn, as the agent writes each step. */
const steps = [
  {
    text: "Connected to Lantern Noodle Bar · discovery read at /.well-known/poppy.json",
    how: "setup" as const,
  },
  {
    text: "Company Agent conversations at http://noodles.localhost:4200/poppy/conversations",
    how: "setup" as const,
  },
  { text: "Started a Poppy Session, signed in", how: "setup" as const },
  { text: "Found 4 API tools at the Company", how: "setup" as const },
  {
    text: "Read http://noodles.localhost:4200/poppy/orders",
    how: "API" as const,
    access: "view" as const,
  },
  {
    text: "Sent a request to http://noodles.localhost:4200/poppy/orders/L-1042/changes",
    how: "API" as const,
    access: "view and change" as const,
    state: "waiting" as const,
  },
  {
    text: "Did not send a request to http://noodles.localhost:4200/poppy/refunds (permission not granted)",
    how: "API" as const,
    state: "failed" as const,
  },
].map((s) => ({ access: null, state: "done" as const, ...s }));

/** A Spanish conversation's words: the User's, and Iris's answers. */
const asked: Message[] = [
  { role: "You", text: "Añade un helado de matcha y muévelo al domingo" },
  {
    role: "Agent",
    text: "He preparado el cambio en Lantern Noodle Bar.",
    from: { origin: lantern, name: LANTERN },
    steps,
    data: '{"order_id":"L-1042","status":"scheduled"}',
  },
  {
    role: "Own",
    text: "Lantern Noodle Bar propone un cambio de $24.50. ¿Lo apruebas?",
    proposals: [{ company: lantern, proposal: "op_order", revision: "r1" }],
  },
];

/** The page's state, with only what these views read. */
const page = (language: Language, more: Partial<Playground> = {}): Playground =>
  ({
    language,
    companies: [],
    former: [],
    messages: [],
    busy: false,
    readOnly: false,
    missing: false,
    discovering: false,
    demo: false,
    conversation: "c".repeat(20),
    addError: "",
    barNote: "",
    error: "",
    task: "",
    instructions: {},
    instructionsShown: {},
    heldBack: {},
    canWrite: (c: CompanyState) => c.scopes.includes("poppy:write"),
    moreAccess: (c: CompanyState) =>
      c.signedIn && !c.scopes.includes("poppy:write"),
    grantShown: () => false,
    statementsShown: () => false,
    extensionSignIn: () => false,
    ...more,
  }) as unknown as Playground;

/** The playground's run view of a conversation: bar, guide, transcript. */
const render = (p: Playground) =>
  [
    renderToStaticMarkup(
      createElement(CompaniesBar, { p, onInspect: () => {} }),
    ),
    renderToStaticMarkup(createElement(Guide, { p })),
    renderToStaticMarkup(
      createElement(Conversation, {
        p,
        transcript: { current: null },
        taskInput: { current: null },
      }),
    ),
  ].join("\n");

const signedIn = (scopes: string, more: Partial<CompanyState> = {}) =>
  at(lantern, LANTERN, { signedIn: true, scopes, ...more });

/** The main states of a conversation's page. */
const states = (language: Language): Record<string, string> => ({
  empty: render(page(language, { companies: [at(lantern, LANTERN)] })),
  "a proposal waiting": render(
    page(language, {
      companies: [
        signedIn("poppy:read poppy:write", { operations: [order()] }),
      ],
      messages: asked,
      lastTurn: lantern,
      // The inbox's count and the Companies bar's panel, opened.
      panel: lantern,
    }),
  ),
  decided: render(
    page(language, {
      companies: [
        signedIn("poppy:read poppy:write", {
          operations: [
            order({
              state: "succeeded",
              approvedBy: { approver: "user" },
              approval: { approved_at: Math.floor(now / 1000) },
              result: { summary: "Order L-1042 updated." },
            }),
            order({
              operation_id: "op_old",
              state: "declined",
              changed: now - 60_000,
            }),
            order({
              operation_id: "op_gone",
              expires_at: new Date(now - 60_000).toISOString(),
              changed: now - 120_000,
            }),
          ],
        }),
      ],
      messages: [
        ...asked,
        { role: "You", text: "Sí, apruébalo" },
        { role: "Error", text: "El chat falló. Inténtalo de nuevo." },
      ],
      lastTurn: lantern,
    }),
  ),
  "an ask": render(
    page(language, {
      companies: [
        at(lantern, LANTERN),
        at(harborline, "Harborline Bank", {
          signingIn: { baseline: 0, since: now, access: "read" },
        }),
      ],
      messages: [{ role: "You", text: "¿Qué hay en el menú?" }],
      lastTurn: lantern,
    }),
  ),
  "the ask under way": renderToStaticMarkup(
    createElement(AskBlock, {
      ask: {
        key: `ask signing ${lantern}`,
        kind: "signing",
        origin: lantern,
        phase: "underway",
      },
      c: at(lantern, LANTERN, {
        signingIn: { baseline: 0, since: now, access: "read" },
      }),
      p: page(language),
      named: true,
    }),
  ),
  "the inbox open": renderToStaticMarkup(
    createElement(InboxList, {
      items: [
        ...pendingItems(
          "c".repeat(20),
          [
            {
              company: { origin: lantern, name: LANTERN },
              operations: [order()],
            },
            {
              company: { origin: harborline, name: "Harborline Bank" },
              operations: [],
              signingIn: true,
            },
          ],
          { resume: lantern },
          now,
          language,
        ).map((item) => ({ ...item, target: "message-1" })),
        // In another conversation, as the agent's API lists it.
        ...pendingItems(
          "d".repeat(20),
          [
            {
              company: { origin: harborline, name: "Harborline Bank" },
              operations: [
                {
                  ...order({ operation_id: "op_pay" }),
                  terms: {
                    source_name: "Checking",
                    destination_name: "Savings",
                    amount_cents: 50000,
                    currency: "USD",
                  },
                },
              ],
            },
          ],
          { which: true },
          now,
          language,
        ),
      ],
      now,
      language,
      onClose: () => {},
      onChoose: () => {},
    }),
  ),
  "signed in read only": render(
    page(language, {
      companies: [signedIn("poppy:read")],
      messages: [
        { role: "You", text: "Muéstrame mis pedidos" },
        {
          role: "Demo",
          text: "Tienes un pedido.",
          from: { origin: lantern, name: LANTERN },
          steps,
        },
      ],
      lastTurn: lantern,
      panel: lantern,
      error: "",
    }),
  ),
  "talking directly, then ended": [
    render(
      page(language, {
        companies: [
          at(lantern, LANTERN, {
            direct: { direct: true, invitation: null, canTalkDirectly: true },
          }),
        ],
        directWith: at(lantern, LANTERN),
        messages: [
          { role: "You", text: "Hola, ¿podéis ayudarme?", direct: true },
          {
            role: "Company",
            author: "Lantern support",
            text: "Of course, what do you need?",
            from: { origin: lantern, name: LANTERN },
          },
        ],
      }),
    ),
    render(
      page(language, {
        companies: [signedIn("poppy:read")],
        messages: asked.slice(0, 1),
        readOnly: true,
      }),
    ),
  ].join("\n"),
});

/**
 * The words a person reads, without what the page shows as it came: a
 * Company's content (its messages, its summary, its result sentence, its
 * exact terms and data), and addresses, scopes and other tokens with a
 * dot, a colon or a slash.
 */
function readable(html: string) {
  return (
    html
      // Demo mode's own examples, which a new conversation offers before
      // its first message, and which run as they are written.
      .replace(/<div class="suggestions">[\s\S]*?<\/div>/g, " ")
      .replace(/<blockquote>[\s\S]*?<\/blockquote>/g, " ")
      .replace(/<pre[^>]*>[\s\S]*?<\/pre>/g, " ")
      .replace(/<code>[\s\S]*?<\/code>/g, " ")
      .replace(/(<span class="company-says"><small>[^<]*<\/small>)[^<]*/g, "$1")
      .replace(
        /<article[^>]*class="message company[^"]*"[\s\S]*?<\/article>/g,
        " ",
      )
      .replace(/(placeholder|aria-label|title)="([^"]*)"/g, " $2 ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&#x27;|&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, "&")
      .split(/\s+/)
      .filter((token) => !/[.:/]\w/.test(token))
      .join(" ")
  );
}

/** The Companies' names, which are theirs. */
const NAMES =
  /Lantern Noodle Bar|Harborline Bank|Lantern support|Juniper Market|Northwind Air|Fernwick Power & Light/g;

/**
 * English words the page used to say, none of which Spanish, Catalan or
 * French writes. Words those languages share with English ("conversation",
 * "message", "total", "public", "test", "demo", "error", "instruction",
 * "Session", "API") are not on it.
 */
const ENGLISH = `
  the and you your what did step steps data signed sign waiting approve
  approved decline declined company companies change changes before after
  expires expired new remove close ask asks account accounts access read
  only with this that for from not nothing try again connected connecting
  pick add keep cancel send proposal proposals terms summary says inspect
  connection standing permission request requests done replaced unknown
  outcome refused found used started sent talked talking directly yourself
  leave going back next goes own words type order items products delivery
  difference previous until another answer finish whether which go is of
  to in at by or it its are was were has have will can could should
`
  .trim()
  .split(/\s+/);

/** The English words left in a page's readable text. */
function englishIn(html: string) {
  const text = readable(html).replace(NAMES, " ");
  // Whole words, accents included: "podéis" holds no "is".
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  return [...new Set(words.filter((w) => ENGLISH.includes(w)))];
}

describe("the page in the conversation's language", () => {
  const spanish = states("es");
  for (const [state, html] of Object.entries(spanish))
    it(`leaves no English of its own in Spanish: ${state}`, () => {
      expect(englishIn(html)).toEqual([]);
    });

  it("is the same page in English, which the check does find", () => {
    const english = states("en");
    expect(englishIn(english["a proposal waiting"]!)).toEqual(
      expect.arrayContaining(["what", "did", "steps", "data", "approve"]),
    );
    expect(english["signed in read only"]).toContain("Signed in · read only");
  });

  it("says each state in Spanish, with the Company's words as they came", () => {
    const waiting = spanish["a proposal waiting"]!;
    expect(waiting).toContain("Qué hizo Iris · 7 pasos");
    expect(waiting).toContain(">Datos<");
    expect(waiting).toContain("Entorno de prueba · nada es real");
    expect(waiting).toContain("Espera tu decisión");
    expect(waiting).toContain("Aprobar $24.50");
    expect(waiting).toContain("1 pendiente</button>");
    expect(waiting).toContain("Franja de entrega");
    expect(waiting).toContain("sábado a las 12:30");
    // The Company's summary and its dishes are its own.
    expect(waiting).toContain(
      "Add a matcha ice cream and move the delivery to Sunday lunch.",
    );
    expect(waiting).toContain("Matcha ice cream");
    expect(waiting).toContain('placeholder="Pregunta a Iris…"');
    expect(spanish["signed in read only"]).toContain(
      "Sesión iniciada · solo lectura",
    );
    expect(spanish["signed in read only"]).toContain("Demo del protocolo");
    expect(spanish.decided).toContain("Aprobada por ti");
    expect(spanish.decided).toContain("Rechazada por ti");
    expect(spanish.decided).toContain("Caducada");
    expect(spanish.decided).toContain("Reintentar");
    expect(spanish["the inbox open"]).toContain(
      "Aprueba o rechaza el cambio de $24.50",
    );
    expect(spanish["the inbox open"]).toContain("En otra conversación");
  });

  it("is spot-checked in Catalan and French", () => {
    for (const language of ["ca", "fr"] as const) {
      const all = states(language);
      for (const state of [
        "a proposal waiting",
        "signed in read only",
        "the inbox open",
      ])
        expect(englishIn(all[state]!), `${language}: ${state}`).toEqual([]);
    }
    const ca = states("ca")["a proposal waiting"]!;
    expect(ca).toContain("Què ha fet Iris · 7 passos");
    expect(ca).toContain("Entorn de prova · res no és real");
    expect(ca).toContain("Aprovar $24.50");
    const fr = states("fr")["signed in read only"]!;
    expect(fr).toContain("Connecté · lecture seule");
    expect(fr).toContain("Environnement de test · rien n&#x27;est réel");
  });

  it("reads back each step the agent writes, and keeps any other line as it is", () => {
    const step = (text: string) =>
      stepIn("es", { text, how: "setup", access: null, state: "done" });
    for (const s of steps) expect(step(s.text)).not.toBe(s.text);
    expect(step("Grant revoked at the Company")).toBe(
      "Grant revoked at the Company",
    );
  });

  it("renders a read dispatch and its HTTP failure without claiming a successful read", () => {
    const url = "/api/statements";
    const step = { text: `Read ${url}`, how: "API", access: "view" } as const;
    expect(
      stepIn("es", {
        ...step,
        state: "done",
        event: { kind: "request", method: "GET", url },
      }),
    ).toBe(`Envió una petición de lectura a ${url}`);
    expect(
      stepIn("es", {
        ...step,
        state: "failed",
        event: { kind: "http-error", method: "GET", url, status: 503 },
      }),
    ).toBe(`La petición a ${url} falló (HTTP 503)`);
    expect(stepIn("es", { ...step, state: "failed" })).toBe(
      `La petición a ${url} falló`,
    );
  });

  it("has every line in every language", () => {
    for (const [key, line] of Object.entries(PAGE_LINES))
      expect(Object.keys(line).sort(), key).toEqual(["ca", "en", "es", "fr"]);
  });
});
