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

describe("scope identifiers in a model's answer", () => {
  it("are listed from the conversation's Companies", () => {
    expect(listedScopes(lab()).sort()).toEqual([...all].sort());
  });

  it.each(all)(
    "takes out %s, in backticks or parentheses by itself, in the answer and what is read aloud",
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
          `Il faut l'accès \`${scope}\` pour continuer.`,
          "Il faut l'accès pour continuer.",
        ],
        [`Cal el permís (\`${scope}\`, \`offline_access\`).`, "Cal el permís."],
      ] as const) {
        const text = amountCheck(run, [], []).final(written, "en");
        expect(text, written).toBe(expected);
        expect(spokenText(text, "en")).not.toContain(scope);
      }
    },
  );

  it("leaves other code spans, unlisted scopes and a scope in the sentence's own words", () => {
    const run = lab();
    for (const written of [
      "Pick the `sun-1300` slot or the `sat-1200` one.",
      "Run `transfers:request --dry-run` to see it.",
      "That needs (`billing:admin`), which no one lists.",
      "The transfers:request permission isn't granted yet.",
      "```\ntransfers:request\n```",
      "Your order (2 dishes) is on its way.",
    ])
      expect(amountCheck(run, [], []).final(written, "en")).toBe(written);
  });

  it("takes them out of the stream too, however the answer is cut", () => {
    const written =
      "Falta el permiso para solicitar transferencias (`transfers:request`). Necesitas `payments:request` para pagar.";
    for (const size of [1, 3, 7, 200]) {
      const sent: string[] = [];
      const stream = amountCheck(lab(), [], [written]).streamed((s) =>
        sent.push(s),
      );
      for (const piece of written.match(new RegExp(`.{1,${size}}`, "gs"))!)
        stream.push(piece);
      stream.end();
      expect(sent.join(""), String(size)).toBe(
        "Falta el permiso para solicitar transferencias. Necesitas para pagar.",
      );
    }
    // Nothing to take out: each piece as it comes, once settled.
    const out: string[] = [];
    const plain = scopeStream((s) => out.push(s), []);
    plain.push("Hello ");
    plain.push("there.");
    plain.end();
    expect(out.join("")).toBe("Hello there.");
  });

  it("is plain text in, plain text out with no scopes", () => {
    expect(withoutScopes("Keep (`a:b`).", [])).toBe("Keep (`a:b`).");
  });
});
