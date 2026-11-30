/**
 * One mechanism for what only the User can do at a Company before a
 * request goes on: each signal, from each kind of tool at the lab's five
 * Companies, becomes the same need; the agent asks about it in its own
 * words, in four languages, with its button; the User answers with a yes
 * or in so many words; the consent asks for exactly what was missing; and
 * once it is given, the agent asks to go on with the request that waited.
 */
import { describe, expect, it, vi } from "vitest";
vi.mock("./deployment", async (actual) => ({
  ...(await actual<typeof import("./deployment")>()),
  isAccountCompany: () => true,
}));
import { ProtocolError } from "@poppy-lab/pap-client";
import { accountCommand } from "./account-command";
import {
  consentFor,
  forgetNeed,
  needOfError,
  needResult,
  needTool,
  noteNeed,
  takeNeed,
  type Need,
} from "./account-needs";
import { answerInputSchema } from "./api-contract/conversations";
import { askNeed, askToResume } from "./chat-questions";
import { connected } from "./company-fixture";
import type { Language } from "./language";
import { askOfChoices, pendingItems } from "./pending";
import { pendingOf } from "./pending-runs";
import type { Connection, Run } from "./runtime";
import { SAYS_YES, yesOrNo } from "./typed-answers";

type Lab = {
  origin: string;
  name: string;
  /** Read-only scopes first, then the ones that change something. */
  read: string[];
  write: string[];
};
const LAB: Record<string, Lab> = {
  juniper: {
    origin: "https://juniper.example",
    name: "Juniper Market",
    read: ["poppy:read"],
    write: ["poppy:write"],
  },
  lantern: {
    origin: "https://lantern.example",
    name: "Lantern Noodle Bar",
    read: ["orders:read"],
    write: ["orders:write"],
  },
  harborline: {
    origin: "https://harborline.example",
    name: "Harborline Bank",
    read: ["accounts:read", "fdx:ACCOUNT_BASIC", "fdx:TRANSACTIONS"],
    write: ["payments:write"],
  },
  fernwick: {
    origin: "https://fernwick.example",
    name: "Fernwick Power",
    read: ["account:read", "espi:summary", "espi:usage"],
    write: ["bills:pay"],
  },
  northwind: {
    origin: "https://northwind.example",
    name: "Northwind Air",
    read: ["trips:read"],
    write: ["trips:write"],
  },
};

/** A connection to one of the lab's Companies, signed in with `granted`. */
function at(lab: Lab, granted?: string): Connection {
  const c = connected(lab.origin, lab.name, granted);
  const profile = c.company!.profile!;
  profile.scopes = [...lab.read, ...lab.write];
  profile.scopeHints = Object.fromEntries([
    ...lab.read.map((s) => [s, { changes: "none" as const }]),
    ...lab.write.map((s) => [s, { changes: "reversible" as const }]),
  ]);
  return c;
}
const runOf = (c: Connection, language: Language): Run => ({
  expires: Date.now() + 60000,
  busy: false,
  calls: 0,
  connections: [c],
  history: [],
  language,
});

/** The words for each language: the question, a yes, and a request. */
const WORDS: Record<
  Language,
  {
    write: RegExp;
    signIn: RegExp;
    again: RegExp;
    access: RegExp;
    yes: string[];
    asks: string[];
  }
> = {
  en: {
    write: /^Ask .+ for change permission to go on with “.+”\?/,
    signIn: /^Sign in on .+'s own page to go on with “.+”\?/,
    again: /^.+ no longer takes your sign-in\. Sign in again/,
    access: /^Ask .+ for the access your request needs to go on with “.+”\?/,
    yes: ["yes", "ok, go ahead", "request permission"],
    asks: [
      "request change permission",
      "request change permissions please",
      "give me access to my transactions",
    ],
  },
  es: {
    write: /^¿Pido a .+ permiso para hacer cambios y seguir con «.+»\?/,
    signIn: /^¿Inicias sesión en la página de .+ para seguir con «.+»\?/,
    again: /^.+ ya no acepta tu sesión\. ¿Vuelves a iniciar sesión/,
    access:
      /^¿Pido a .+ el acceso que necesita tu petición para seguir con «.+»\?/,
    yes: ["sí", "vale", "pide el permiso"],
    asks: [
      "pide permiso para hacer cambios",
      "solicita permiso de cambios",
      "dame acceso a mis transacciones",
    ],
  },
  ca: {
    write: /^Demano a .+ permís per fer canvis i continuar amb «.+»\?/,
    signIn: /^Inicies sessió a la pàgina de .+ per continuar amb «.+»\?/,
    again: /^.+ ja no accepta la teva sessió\. Tornes a iniciar sessió/,
    access:
      /^Demano a .+ l'accés que necessita la teva petició per continuar amb «.+»\?/,
    yes: ["sí", "d'acord", "demana permís"],
    asks: [
      "demana permís per fer canvis",
      "demanar el permís de canvis",
      "dona'm accés a les transaccions",
    ],
  },
  fr: {
    write:
      /^Demander à .+ l'autorisation de faire des modifications pour continuer « .+ » \?/,
    signIn: /^Vous connecter sur la page de .+ pour continuer « .+ » \?/,
    again: /^.+ n'accepte plus votre connexion\. Vous reconnecter/,
    access:
      /^Demander à .+ l'accès dont votre demande a besoin pour continuer « .+ » \?/,
    yes: ["oui", "d'accord", "demande la permission"],
    asks: [
      "demande la permission de faire des modifications",
      "demander l'autorisation de modifier",
      "donne-moi l'accès à mes transactions",
    ],
  },
};

/**
 * The inbox's line for each question, in each language, exactly: never a
 * permission's own name, which is the Company's identifier.
 */
const INBOX: Record<
  Language,
  Record<"write" | "signIn" | "again" | "access", string>
> = {
  en: {
    write: "Give change permission, if you want the change",
    signIn: "Sign in, read only, to go on",
    again: "Sign in again: the company no longer takes your sign-in",
    access: "Give the access your request needs, read only, to go on",
  },
  es: {
    write: "Da permiso de cambios, si quieres el cambio",
    signIn: "Inicia sesión, solo lectura, para seguir",
    again: "Vuelve a iniciar sesión: la empresa ya no acepta tu sesión",
    access: "Da el acceso que necesita tu petición, solo lectura, para seguir",
  },
  ca: {
    write: "Dona permís de canvis, si vols el canvi",
    signIn: "Inicia sessió, només lectura, per continuar",
    again: "Torna a iniciar sessió: l'empresa ja no accepta la teva sessió",
    access:
      "Dona l'accés que necessita la teva petició, només lectura, per continuar",
  },
  fr: {
    write: "Donnez l'autorisation de modifier, si vous voulez la modification",
    signIn: "Connectez-vous, en lecture seule, pour continuer",
    again: "Reconnectez-vous : l'entreprise n'accepte plus votre connexion",
    access:
      "Donnez l'accès dont votre demande a besoin, en lecture seule, pour continuer",
  },
};

/**
 * Each signal: the Company, what the User has there, where the signal
 * came from (the tool kind), the need it is, the consent that meets it,
 * and which question the agent asks.
 */
const SIGNALS: Array<{
  company: Lab;
  granted?: string;
  source: string;
  signal: (c: Connection) => void;
  consent: { access: "read" | "write"; scopes?: string[] };
  asks: "write" | "signIn" | "again" | "access";
}> = [
  {
    company: LAB.juniper!,
    granted: "poppy:read",
    source: "an OpenAPI change, stopped before the Company (the basket)",
    signal: (c) => noteNeed(c, { kind: "scopes", scopes: ["poppy:write"] }),
    consent: { access: "write", scopes: ["poppy:write"] },
    asks: "write",
  },
  {
    company: LAB.lantern!,
    granted: "orders:read",
    source: "the Company's own 403 insufficient_scope, naming its scope",
    signal: (c) =>
      noteNeed(
        c,
        needOfError(
          c,
          Object.assign(new ProtocolError(403, "insufficient_scope"), {
            scopes: ["orders:write"],
          }),
        )!,
      ),
    consent: { access: "write", scopes: ["orders:write"] },
    asks: "write",
  },
  {
    company: LAB.harborline!,
    granted: "accounts:read fdx:ACCOUNT_BASIC",
    source: "an FDX-shaped tool, a data cluster the grant lacks",
    signal: (c) =>
      noteNeed(c, { kind: "scopes", scopes: ["fdx:TRANSACTIONS"] }),
    consent: { access: "read", scopes: ["fdx:TRANSACTIONS"] },
    asks: "access",
  },
  {
    company: LAB.fernwick!,
    granted: "account:read espi:summary",
    source: "an ESPI-shaped tool, a scope the grant lacks",
    signal: (c) => noteNeed(c, { kind: "scopes", scopes: ["espi:usage"] }),
    consent: { access: "read", scopes: ["espi:usage"] },
    asks: "access",
  },
  {
    company: LAB.northwind!,
    granted: "trips:read",
    source: "the Company's agent asking for an authorization (§8.11)",
    signal: (c) =>
      noteNeed(c, { kind: "scopes", scopes: ["trips:read", "trips:write"] }),
    consent: { access: "write", scopes: ["trips:write"] },
    asks: "write",
  },
  {
    company: LAB.lantern!,
    source: "any tool, signed out",
    signal: (c) => noteNeed(c, { kind: "signin" }),
    consent: { access: "read" },
    asks: "signIn",
  },
  {
    company: LAB.juniper!,
    granted: "poppy:read",
    source: "the model's own tool, for a change it can't propose",
    signal: (c) => void needTool(c).execute({ need: "permission" }),
    consent: { access: "write" },
    asks: "write",
  },
  {
    company: LAB.harborline!,
    granted: "accounts:read payments:write",
    source: "a token the Company no longer takes",
    signal: (c) => {
      c.accountUnavailable = true;
      noteNeed(c, needOfError(c, new ProtocolError(401, "invalid_token"))!);
    },
    consent: { access: "write" },
    asks: "again",
  },
];

describe("what only the User can do at a Company, as one need", () => {
  for (const row of SIGNALS)
    for (const language of ["en", "es", "ca", "fr"] as const)
      it(`${row.company.name}: ${row.source} (${language})`, async () => {
        const c = at(row.company, row.granted);
        const run = runOf(c, language);
        await row.signal(c);
        const need = takeNeed(c)!;
        expect(consentFor(c, need)).toEqual(row.consent);
        // Asked once: the need is taken with the question.
        expect(takeNeed(c)).toBeUndefined();
        const question = askNeed(
          run,
          c,
          need,
          [],
          "añade una bolsa de naranjas",
        )!;
        expect(question.text).toMatch(WORDS[language][row.asks]);
        expect(question.choices).toHaveLength(1);
        // The button says what it asks for: the access, and the exact
        // permissions the Company named, which the sign-in asks for.
        expect(question.choices[0]!.answer).toEqual({
          signin: {
            company: row.company.origin,
            access: row.consent.access,
            ...(row.consent.scopes ? { scopes: row.consent.scopes } : {}),
          },
        });
        // What waits for the User says what is asked, from the ask's own
        // fields: once, the same on the agent's API (`GET /api/v1/pending`)
        // as the page reads it from the question's button.
        expect(pendingOf("c1", run).map((item) => item.text)).toEqual([
          INBOX[language][row.asks],
        ]);
        const page = pendingItems(
          "c1",
          [
            {
              company: { origin: row.company.origin, name: row.company.name },
              operations: [],
              signedIn: !!c.accountToken && !c.accountUnavailable,
              ...(c.accountToken && c.accountUnavailable
                ? { accessLost: true }
                : {}),
            },
          ],
          askOfChoices(question.choices),
          Date.now(),
          language,
        );
        expect(page.map((item) => item.text)).toEqual([
          INBOX[language][row.asks],
        ]);
        // The waiting request, with exactly what it waits for.
        expect(run.asking).toEqual({
          signin: { company: row.company.origin, access: row.consent.access },
        });
        expect(c.resume).toMatchObject({
          asked: "añade una bolsa de naranjas",
          access: row.consent.access,
          ...(row.consent.scopes ? { scopes: row.consent.scopes } : {}),
        });
        // One entry in the transcript, the question with its button.
        expect(run.transcript!.at(-1)).toMatchObject({
          content: question.text,
          choices: question.choices,
        });
        // Answered by a yes, or by a request in so many words.
        for (const yes of WORDS[language].yes)
          expect(yesOrNo(yes, SAYS_YES.signin)).toBe("yes");
        for (const words of WORDS[language].asks)
          expect(accountCommand(words, [])?.verb).toMatch(/^(write|access)$/);
        // Once the consent gives what was missing, the agent asks to go on.
        c.accountToken = "refresh-new";
        delete c.accountUnavailable;
        c.scopes = [
          ...new Set([
            ...(row.granted ?? "").split(" ").filter(Boolean),
            ...row.company.read,
            ...(row.consent.access === "write" ? row.company.write : []),
            ...(row.consent.scopes ?? []),
          ]),
        ].join(" ");
        const goOn = askToResume(run, c)!;
        expect(goOn.text).toContain("añade una bolsa de naranjas");
        expect(goOn.choices[0]!.answer).toEqual({
          resume: row.company.origin,
        });
      });

  it("asks nothing to go on when the consent didn't give what the request waited for", () => {
    const c = at(LAB.harborline!, "accounts:read fdx:ACCOUNT_BASIC");
    const run = runOf(c, "en");
    askNeed(
      run,
      c,
      { kind: "scopes", scopes: ["fdx:TRANSACTIONS"] },
      [],
      "my transactions",
    );
    // The person left that cluster unticked on the bank's page.
    c.scopes = "accounts:read fdx:ACCOUNT_BASIC";
    expect(askToResume(run, c)).toBeUndefined();
    expect(c.resume).toBeUndefined();
  });

  it("makes several signals in one turn one need, and asks nothing when nothing would help", () => {
    const c = at(LAB.juniper!, "poppy:read");
    noteNeed(c, { kind: "scopes", scopes: ["poppy:write"] });
    noteNeed(c, { kind: "scopes", scopes: ["poppy:read"] });
    expect(takeNeed(c)).toEqual({
      kind: "scopes",
      scopes: ["poppy:write", "poppy:read"],
    });
    noteNeed(c, { kind: "scopes", scopes: ["poppy:write"] });
    noteNeed(c, { kind: "again" });
    expect(takeNeed(c)).toEqual({ kind: "again" });
    // A newer request here: what an earlier one needed goes.
    noteNeed(c, { kind: "signin" });
    forgetNeed(c);
    expect(takeNeed(c)).toBeUndefined();
    // Every permission granted already: nothing to ask for.
    const all = at(LAB.juniper!, "poppy:read poppy:write");
    expect(consentFor(all, { kind: "scopes", scopes: ["poppy:write"] })).toBe(
      undefined,
    );
    expect(consentFor(all, { kind: "scopes", scopes: [] })).toBeUndefined();
    // Signed in already, a sign-in is not what is missing.
    expect(consentFor(all, { kind: "signin" })).toBeUndefined();
  });

  it("asks for at most 16 permissions, each once and each one the Company lists", () => {
    // A bank that lists 20 read-only data clusters, signed in with none.
    const many = Array.from({ length: 20 }, (_, i) => `fdx:CLUSTER_${i}`);
    const bank: Lab = { ...LAB.harborline!, read: many, write: [] };
    const c = at(bank, "accounts:read");
    const run = runOf(c, "en");
    // Tools named them over several requests, some twice, and one the bank
    // doesn't list at all.
    noteNeed(c, { kind: "scopes", scopes: many.slice(0, 12) });
    noteNeed(c, {
      kind: "scopes",
      scopes: [...many.slice(6), "fdx:NOT_LISTED", many[0]!],
    });
    expect((takeNeed(c) as { scopes: string[] }).scopes.length).toBeLessThan(
      17,
    );
    const question = askNeed(
      run,
      c,
      { kind: "scopes", scopes: [...many, ...many, "fdx:NOT_LISTED"] },
      [],
      "my transactions",
    )!;
    const answer = question.choices[0]!.answer as {
      signin: { scopes: string[] };
    };
    const asked = answer.signin.scopes;
    expect(asked).toHaveLength(16);
    expect(new Set(asked).size).toBe(16);
    expect(asked.every((s) => many.includes(s))).toBe(true);
    expect(c.resume?.scopes).toEqual(asked);
    // Sent back as it came, it is a valid answer.
    expect(answerInputSchema.safeParse(answer).success).toBe(true);
  });

  it("tells the model the agent asks, and never names a control", () => {
    for (const need of [
      { kind: "signin" },
      { kind: "again" },
      { kind: "scopes", scopes: ["poppy:write"] },
    ] satisfies Need[]) {
      const told = JSON.stringify(needResult(need, false));
      expect(told).toContain("asks the user for this itself");
      expect(told).not.toMatch(
        /Request change permission|Sign in control|Press/,
      );
    }
  });
});

describe("a need for a read", () => {
  it("stays a read only while every request that needed it was one", () => {
    const c = connected("https://bank.example", "Harborline Bank");
    noteNeed(c, { kind: "signin", read: true });
    noteNeed(c, { kind: "signin", read: true });
    expect(takeNeed(c)).toEqual({ kind: "signin", read: true });
    noteNeed(c, { kind: "signin", read: true });
    noteNeed(c, { kind: "signin" });
    expect(takeNeed(c)).toEqual({ kind: "signin" });
  });
});
