import { describe, expect, it } from "vitest";
import { amountCheck } from "./amount-check";
import { connected } from "./company-fixture";
import type { Run } from "./runtime";
import { listedScopes, scopeStream, withoutScopes } from "./scope-names";
import { spokenText } from "./spoken";

/** Every scope the lab's Companies list in their discovery documents. */
const LAB: Record<string, readonly string[]> = {
  "Juniper Market": ["poppy:read", "poppy:write", "poppy:browser-sign-in"],
  "Lantern Noodle Bar": [
    "orders:read",
    "orders:write",
    "poppy:browser-sign-in",
  ],
  "Harborline Bank": [
    "accounts:read",
    "transactions:read",
    "cards:read",
    "recipients:read",
    "budgets:read",
    "cards:write",
    "transactions:write",
    "budgets:write",
    "payments:request",
    "transfers:request",
    "fdx:ACCOUNT_BASIC",
    "fdx:ACCOUNT_DETAILED",
    "fdx:TRANSACTIONS",
    "fdx:STATEMENTS",
    "fdx:CUSTOMER_CONTACT",
    "offline_access",
    "poppy:browser-sign-in",
  ],
  "Northwind Air": [
    "flights:search",
    "bookings:read",
    "profile:read",
    "preferences:write",
    "bookings:change",
  ],
  "Fernwick Power & Light": [
    "account:read",
    "plan:write",
    "espi:usage",
    "espi:summary",
    "espi:customer",
    "offline_access",
    "poppy:browser-sign-in",
  ],
};

/** A conversation with each of the lab's Companies, listing its scopes. */
const lab = (): Run => ({
  protocol: "1.0",
  expires: Date.now() + 60000,
  calls: 0,
  busy: false,
  history: [],
  connections: Object.entries(LAB).map(([name, scopes], i) => {
    const connection = connected(`https://c${i}.example`, name);
    connection.company!.document.auth = {
      scopes: Object.fromEntries(scopes.map((s) => [s, `What ${s} covers.`])),
    } as never;
    return connection;
  }),
});
const all = [...new Set(Object.values(LAB).flat())];
/** The answer the User gets, as the turn's check gives it. */
const final = (run: Run, written: string) =>
  amountCheck(run, [], [written]).final(written, "en");
/** The same answer streamed in pieces of `size`: what the deltas join to. */
const streamed = (run: Run, written: string, size: number) => {
  const sent: string[] = [];
  const stream = amountCheck(run, [], [written]).streamed((s) => sent.push(s));
  for (const piece of written.match(new RegExp(`.{1,${size}}`, "gs")) ?? [])
    stream.push(piece);
  stream.end();
  return sent.join("");
};
const SIZES = [1, 2, 3, 5, 7, 11, 17, 400];

describe("scope identifiers in a model's answer", () => {
  it("are listed from the conversation's Companies", () => {
    expect(listedScopes(lab()).sort()).toEqual([...all].sort());
  });

  it.each(all)(
    "takes out %s where it stands alone, in the answer, what is read aloud and the stream",
    (scope) => {
      const run = lab();
      for (const [written, expected] of [
        [
          `No puedo proponerlo porque falta el permiso (\`${scope}\`). ¿Me das ese permiso?`,
          "No puedo proponerlo porque falta el permiso. ¿Me das ese permiso?",
        ],
        [
          `It needs the permission (${scope}) first.`,
          "It needs the permission first.",
        ],
        [
          `Il faut l'accès (scope : \`${scope}\`) pour continuer.`,
          "Il faut l'accès pour continuer.",
        ],
        [`Cal el permís (\`${scope}\`, \`offline_access\`).`, "Cal el permís."],
        [`(\`${scope}\`) Pide el permiso.`, "Pide el permiso."],
        [`I can't yet. (\`${scope}\`) Ask for it.`, "I can't yet. Ask for it."],
        [
          `Permisos que faltan:\n- \`${scope}\`\n- \`offline_access\`\n\n¿Los pido?`,
          "Permisos que faltan:\n\n¿Los pido?",
        ],
        [`Il manque :\n- \`${scope}\``, "Il manque :"],
        [
          `Falta:\n- \`${scope}\`: lo que pides\n- el saldo`,
          "Falta:\n- lo que pides\n- el saldo",
        ],
      ] as const) {
        const text = final(run, written);
        expect(text, written).toBe(expected);
        expect(spokenText(text, "en")).not.toContain(scope);
        for (const size of SIZES)
          expect(streamed(run, written, size), `${written} by ${size}`).toBe(
            text,
          );
      }
    },
  );

  it("leaves a scope the sentence needs, other code spans and code fences as written", () => {
    const run = lab();
    for (const written of [
      // The object of the sentence: taking it out would break it.
      "Use `transfers:request`, `accounts:read`.",
      "You need `transfers:request`.",
      "Necesitas `payments:request` para pagar.",
      "Il te faut `orders:write` pour ça.",
      "Pick the `sun-1300` slot or the `sat-1200` one.",
      "Run `transfers:request --dry-run` to see it.",
      "That needs (`billing:admin`), which no one lists.",
      "The transfers:request permission isn't granted yet.",
      "```\n(`transfers:request`)\n- `orders:read`\n```",
      'Then:\n```json\n{"scope": "(transfers:request)"}\n```\nDone.',
      "Your order (2 dishes) is on its way.",
    ]) {
      expect(final(run, written), written).toBe(written);
      for (const size of SIZES)
        expect(streamed(run, written, size), `${written} by ${size}`).toBe(
          written,
        );
    }
  });

  it("never takes words a Company lists as scopes that are no identifiers", () => {
    // A Company's scopes are its own content: "pending", "not approved"
    // or an amount are no identifiers, and take nothing out.
    const run = lab();
    run.connections[0]!.company!.document.auth = {
      scopes: {
        pending: "x",
        "not approved": "x",
        "USD 15.00": "x",
        "15.00": "x",
        approve: "x",
      },
    } as never;
    expect(listedScopes(run)).not.toEqual(
      expect.arrayContaining(["pending", "not approved", "USD 15.00"]),
    );
    for (const written of [
      "Harborline's transfer of USD 15.00 is still pending (pending) and not approved.",
      "La transferencia (pending) de USD 15.00 sigue (not approved).",
      "Le virement (USD 15.00) attend (approve).",
    ])
      expect(final(run, written), written).toBe(written);
  });

  it("reads as identifiers every scope the lab's Companies publish, and no domain, abbreviation or word", () => {
    for (const scope of all)
      expect(listedScopes(lab()), scope).toContain(scope);
    const run = lab();
    run.connections[0]!.company!.document.auth = {
      scopes: Object.fromEntries(
        ["harborline.com", "e.g", "St.Louis", "Pending", "read", "USD:15"].map(
          (s) => [s, "x"],
        ),
      ),
    } as never;
    expect(listedScopes(run)).toEqual(
      expect.not.arrayContaining([
        "harborline.com",
        "e.g",
        "St.Louis",
        "Pending",
        "read",
        "USD:15",
      ]),
    );
    for (const written of [
      "Pay at (harborline.com) or by phone.",
      "Bring a card (e.g) to the counter.",
      "It ships to (St.Louis) on Monday.",
    ])
      expect(final(run, written), written).toBe(written);
  });

  it.each([
    // At a line's end, after a sentence: the sentence's space stays, as
    // the stream sent it, and the paragraph after it goes on.
    [
      "I can't propose it yet. (`transfers:request`)\n\nShall I ask for access?",
      "I can't propose it yet. \n\nShall I ask for access?",
    ],
    [
      "Todavía no puedo. (`transfers:request`)\nPide el permiso.",
      "Todavía no puedo. \nPide el permiso.",
    ],
    // At a paragraph's end, mid-sentence.
    [
      "Encara no ho puc proposar per manca de permís (`transfers:request`)\n\nEl demano?",
      "Encara no ho puc proposar per manca de permís\n\nEl demano?",
    ],
    // At the text's end, after a sentence and within one.
    ["Je ne peux pas encore. (`transfers:request`)", "Je ne peux pas encore. "],
    ["It needs more access (`transfers:request`)", "It needs more access"],
  ])(
    "streams what the answer keeps, at the end of a line, a paragraph or the text: %j",
    (written, expected) => {
      const run = lab();
      expect(final(run, written)).toBe(expected);
      for (const size of [...SIZES, 4, 6, 8, 9, 10, 13])
        expect(streamed(run, written, size), String(size)).toBe(expected);
    },
  );

  it("joins the stream to the answer for any text and any cut", () => {
    // Pieces an answer is made of, in any order: parentheticals and list
    // items of identifiers, prose, code, spaces and line ends.
    const pieces = [
      "I can't propose it yet.",
      " ",
      "\n",
      "\n\n",
      "(`transfers:request`)",
      " (`orders:read`, `offline_access`)",
      " (scope: `fdx:TRANSACTIONS`)",
      "- `orders:read`",
      "- `poppy:read`: see your basket",
      "Necesitas `payments:request` para pagar.",
      "¿Lo pido?",
      "```\n(`orders:write`)\n```",
      "Your order (2 dishes) is on its way",
      "!",
      "permiso",
    ];
    // A fixed seed: the same texts and cuts each run.
    let seed = 20261201;
    const next = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const run = lab();
    for (let i = 0; i < 400; i++) {
      const count = 1 + Math.floor(next() * 8);
      const written = Array.from(
        { length: count },
        () => pieces[Math.floor(next() * pieces.length)]!,
      ).join("");
      const size = 1 + Math.floor(next() * 12);
      // An answer is words: one of only space is no answer.
      if (!written.trim()) continue;
      // Space at the very end is no part of an answer's message, which
      // ends where its words do (`answer-stream.ts`).
      expect(
        streamed(run, written, size).trimEnd(),
        JSON.stringify([written, size]),
      ).toBe(final(run, written).trimEnd());
    }
  });

  it("is plain text in, plain text out with no scopes", () => {
    expect(withoutScopes("Keep (`a:b`).", [])).toBe("Keep (`a:b`).");
    const out: string[] = [];
    const plain = scopeStream((s) => out.push(s), []);
    plain.push("Hello ");
    plain.push("there.");
    plain.end();
    expect(out.join("")).toBe("Hello there.");
  });
});
