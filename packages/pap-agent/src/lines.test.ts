/**
 * Every line the agent's code writes, in every language it speaks, as a
 * table: the snapshot is the whole of what a User can read from the
 * agent's own code. Facts are the ones given, exactly, in each language.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { LANGUAGES } from "./language";
import { LINES, say, type LineKey, type LineParams } from "./lines";
import { outcomeUnknown } from "./operation-model-result";

const lantern = { name: "Lantern Noodle Bar" };
const two = { names: ["Lantern Noodle Bar", "Harborline Bank"] };
const what = { what: "the $88.00 change at Lantern Noodle Bar" };

/** Each line with the facts it is said with, in one or more ways. */
const SAMPLES: { [K in LineKey]: Array<LineParams<K>> } = {
  approveButton: [{ what: "$88.00" }],
  declineButton: [{ what: "this change" }],
  thisChange: [{}],
  proposalAt: [lantern],
  signInButton: [lantern],
  writeButton: [lantern],
  signOutButton: [lantern],
  resumeButton: [{}],
  talkButton: [lantern],
  notNowButton: [{}],
  removeButton: [two],
  swapButton: [{ remove: "Juniper Market", connect: "Lantern Noodle Bar" }],
  chooseAnotherButton: [{}],
  keepButton: [two],
  signInAsk: [lantern, { ...lantern, request: "my orders" }],
  signInAskSpoken: [
    { ...lantern, goOn: false },
    { ...lantern, goOn: true },
  ],
  writeAsk: [lantern, { ...lantern, request: "move it to Sunday" }],
  writeAskSpoken: [
    { ...lantern, goOn: false },
    { ...lantern, goOn: true },
  ],
  againAsk: [lantern, { ...lantern, request: "move it to Sunday" }],
  againAskSpoken: [
    { ...lantern, goOn: false },
    { ...lantern, goOn: true },
  ],
  accessAsk: [lantern, { ...lantern, request: "my orders" }],
  accessAskSpoken: [
    { ...lantern, goOn: false },
    { ...lantern, goOn: true },
  ],
  accessButton: [lantern],
  canChangeAlready: [lantern],
  noChangePermission: [lantern],
  whichChangePermission: [{ names: ["Lantern Noodle Bar", "Juniper Market"] }],
  signInOpening: [
    { ...lantern, write: false },
    { ...lantern, write: true },
  ],
  signInTabOpen: [
    { ...lantern, write: false },
    { ...lantern, write: true },
  ],
  signInTabBlocked: [lantern],
  signInFailed: [lantern],
  signInLink: [lantern],
  resumeAsk: [{ ...lantern, request: "my orders" }],
  resumeAskSpoken: [lantern],
  resumeNoLonger: [{ request: "my orders" }],
  resumeReading: [{ ...lantern, request: "my orders" }],
  acknowledged: [{ thanks: true }, { thanks: false }],
  forgotEarlier: [{}],
  withdrawAsk: [what],
  declineAsk: [what],
  notAskedFree: [{ request: "my orders" }],
  notApprovedYet: [what],
  couldntRead: [{ question: "Shall I approve it?" }],
  typedInDemo: [{}],
  whichOption: [
    {
      options: [
        "Approve the $88.00 change at Lantern Noodle Bar",
        "Decline the $88.00 change at Lantern Noodle Bar",
      ],
    },
  ],
  waitButton: [{}],
  correctionKept: [what],
  restNotAsked: [{ request: "only this week" }],
  earlierSignIn: [lantern],
  noLocalRevision: [{}],
  localDraftReady: [{}],
  termsReady: [{}],
  noTerms: [{}],
  changeReady: [{}],
  approvedOnInstruction: [what],
  instructionOff: [{ name: "Lantern", limit: "$50.00" }],
  askSignIn: [lantern],
  askWrite: [lantern],
  waitingForYou: [{}],
  askUnderway: [lantern],
  askLost: [lantern],
  askInvitation: [lantern, { ...lantern, reason: "About your refund" }],
  openPageAgain: [lantern],
  requestChangeButton: [{}],
  signInAgainButton: [lantern],
  askDoneWrite: [lantern],
  askDoneSignIn: [
    { ...lantern, write: false },
    { ...lantern, write: true },
  ],
  stayedSignedOut: [lantern, { ...lantern, waited: "my orders" }],
  accessUnchanged: [lantern, { ...lantern, waited: "my orders" }],
  didntResume: [lantern, { ...lantern, waited: "my orders" }],
  nothingToResume: [{}, lantern],
  notConnectedAnyMore: [lantern],
  noSignInOffered: [{ names: ["Lantern Noodle Bar"] }, two],
  alreadySignedIn: [lantern],
  whichSignIn: [two],
  nothingToSignIn: [{}],
  noCompanyYet: [{}],
  notSignedIn: [{ names: ["Lantern Noodle Bar"] }],
  notSignedInAnywhere: [{}],
  whichSignOut: [two],
  signOutAsk: [lantern],
  signOutAskSpoken: [lantern],
  signedOut: [lantern],
  signOutFailed: [lantern],
  stayedSignedIn: [two],
  invitationAsk: [lantern],
  invitationAskSpoken: [lantern],
  invitationGone: [lantern],
  directOpen: [lantern],
  directDeclined: [lantern],
  directClosed: [lantern],
  proposalGone: [
    { ...what, approve: true },
    { ...what, approve: false },
  ],
  termsChanged: [{ ...lantern, approve: true }],
  performed: [{ ...lantern, ...what }],
  approvalRefused: [lantern],
  declined: [lantern],
  notSent: [{ ...lantern, approve: true }],
  stillWaitsOne: [what],
  figureUnsure: [{ count: 1 }, { count: 2 }],
  outcomeWaits: [
    { ...what, ...lantern, refused: false },
    { ...what, ...lantern, refused: true },
  ],
  outcomeDone: [
    { ...what, ...lantern, by: "you", changes: [] },
    {
      ...what,
      ...lantern,
      by: "agent",
      changes: ["“Pork gyoza”: 5 → 6 (+1)", "Total: $49.00 → $55.00 (+$6.00)"],
    },
    { ...what, ...lantern, by: "yourWord", changes: [] },
  ],
  outcomeDeclined: [
    { ...what, byAgent: false },
    { ...what, byAgent: true },
  ],
  outcomeRefused: [{ ...what, ...lantern }],
  outcomeExpired: [
    { ...what, yourWord: false },
    { ...what, yourWord: true },
  ],
  outcomeUncertain: [{ ...what, ...lantern }],
  notDoneYet: [
    { names: [what.what] },
    { names: [what.what, "the $25.00 transfer at Harborline Bank"] },
  ],
  stillWaitMany: [
    {
      names: [
        "the $88.00 change at Lantern Noodle Bar",
        "the $500.00 transfer at Harborline Bank",
      ],
    },
  ],
  alreadyApproved: [
    { ...lantern, ...what, byAgent: false },
    { ...lantern, ...what, byAgent: true },
  ],
  alreadyDeclined: [{ ...lantern, ...what }],
  outcomeUnknown: [{ ...lantern, ...what }],
  expired: [{ ...what, approve: true }],
  noLongerWaits: [{ ...what, approve: false }],
  offeredCompanies: [two, { names: [] }],
  whichOneMeant: [two],
  lookThereTooFor: [two],
  togetherButton: [two],
  offerConnect: [
    { ...lantern, goOn: true },
    { ...lantern, goOn: false },
  ],
  canHelpWith: [
    { topics: ["the menu", "orders"] },
    { ...lantern, topics: ["the menu", "orders", "deliveries"] },
  ],
  whichArea: [{ areas: ["food orders", "banking", "travel"] }],
  noSuchCompany: [{}, { named: "Acme Bakery" }],
  noSuchConnected: [
    { named: "Acme Bakery", names: [] },
    { named: "Acme Bakery", ...two },
  ],
  whichToRemove: [two],
  noneToRemove: [{}],
  removeAsk: [two],
  removeRevokes: [{}, { at: ["Harborline Bank"] }],
  removeDropsProposals: [
    { count: 1, many: false },
    { count: 2, many: true },
  ],
  connectAgainAnyTime: [{ many: false }, { many: true }],
  restAfter: [{}],
  restDropped: [{}],
  kept: [
    { names: ["Lantern Noodle Bar"], revoked: false },
    { ...two, revoked: true },
  ],
  nothingRemoved: [{}],
  connectedFor: [lantern],
  swapAsk: [
    { ...lantern, most: 6, remove: "Juniper Market", least: true },
    { ...lantern, most: 6, remove: "Juniper Market", least: false },
  ],
  swapWhich: [{ ...lantern, ...two }],
  swapKept: [lantern],
  noRoomLeft: [{ ...lantern, most: 6 }],
  notConnectedThen: [two],
  tooManyAtOnce: [
    {
      names: [
        "Lantern Noodle Bar",
        "Harborline Bank",
        "Juniper Market",
        "Fernwick Power & Light",
      ],
      most: 3,
    },
  ],
  alreadyConnected: [lantern],
  couldntConnect: [lantern],
  connected: [two],
  signInOffered: [{ many: false }, { many: true }],
  askNow: [{ many: false }, { many: true }],
  notConnectedTo: [lantern],
  removedRevoked: [lantern],
  removed: [lantern],
  readGone: [{}],
  noCompanyNow: [{}],
  serviceSuggestion: [{ name: "service.example" }, { name: undefined }],
  noRequestWaiting: [{}],
  isItFor: [
    { ...two, why: "none" },
    { ...two, why: "both" },
  ],
  noAnswer: [
    { names: [], did: "nothing" },
    { names: ["Lantern Noodle Bar"], did: "read" },
    { names: ["Lantern Noodle Bar"], did: "agent" },
    { names: ["Lantern Noodle Bar"], did: "proposed" },
  ],
  noAnswerUncertain: [{ names: ["Lantern Noodle Bar"] }],
  noCompanyToAsk: [two, { names: [] }],
  demoGuided: [{ none: false }, { none: true }],
  needsTwo: [
    {
      reads: "Fernwick Power & Light",
      pays: "Harborline Bank",
      absent: ["Fernwick Power & Light"],
      have: 1,
      remove: 0,
    },
    {
      reads: "Fernwick Power & Light",
      pays: "Harborline Bank",
      absent: ["Fernwick Power & Light", "Harborline Bank"],
      have: 3,
      remove: 2,
    },
  ],
  sessionRefused: [{}],
  signInRequired: [{}],
  companyError: [
    {
      ...lantern,
      status: 409,
      facts: " insufficient_funds (available balance: 3,210.55)",
    },
  ],
  conversationLimit: [{ count: 5 }],
  proposalsFull: [lantern, {}],
  removalUnsettled: [
    { ...lantern, signedIn: true },
    { ...lantern, signedIn: false },
  ],
  chatFailed: [{}],
  freeModel: [
    { why: "notDeployed" },
    { why: "allowance" },
    { why: "hour", count: 20 },
  ],
};

/** The facts the samples fill in, which are no words of the lines' own. */
const SAMPLES_FACTS = [
  "Lantern Noodle Bar",
  "Harborline Bank",
  "Juniper Market",
  "Fernwick Power & Light",
];

/**
 * A control named by its label or where it sits on a page, in each
 * language: a box, a button, a bar, a link, a tab, a field or a card,
 * below, to press or click. A voice or another app has none of them.
 */
const controlWords = (list: string) =>
  new RegExp(`(?<!\\p{L})(?:${list})(?!\\p{L})`, "iu");
const CONTROLS: Record<"en" | "es" | "ca" | "fr", RegExp> = {
  en: controlWords(
    "box|boxes|button|buttons|press|click|bar|link|links|below|tab|tabs|field|fields|(?<!gift )cards?",
  ),
  es: controlWords(
    "cuadro|casilla|botón|botones|pulsa|pulse|clic|barra|enlace|enlaces|abajo|pestaña|pestañas|campo|campos|tarjeta|tarjetas",
  ),
  ca: controlWords(
    "quadre|casella|botó|botons|prem|clica|clic|barra|enllaç|enllaços|sota|pestanya|pestanyes|camp|camps|targeta|targetes",
  ),
  fr: controlWords(
    "case|bouton|boutons|appuyez|appuie|cliquez|clique|clic|barre|lien|liens|ci-dessous|onglet|onglets|champ|champs|carte|cartes",
  ),
};
const here = path.dirname(fileURLToPath(import.meta.url));
const sourceOf = (file: string) => readFileSync(path.join(here, file), "utf8");

const render = (key: LineKey) =>
  LINES[key] as Record<string, (p: unknown) => string>;

describe("the agent's own lines", () => {
  it("are all in every language, as the table shows them", () => {
    const table = Object.fromEntries(
      (Object.keys(LINES) as LineKey[]).map((key) => [
        key,
        SAMPLES[key].map((params) =>
          Object.fromEntries(
            LANGUAGES.map((language) => [
              language,
              render(key)[language]!(params),
            ]),
          ),
        ),
      ]),
    );
    expect(table).toMatchSnapshot();
  });

  it("never name the agent: it speaks for itself, and its name is configuration", () => {
    for (const key of Object.keys(LINES) as LineKey[])
      for (const params of SAMPLES[key])
        for (const language of LANGUAGES) {
          const line = render(key)[language]!(params);
          expect(line).not.toMatch(/\bIris\b|\bAgent\b/);
          expect(line.trim()).toBe(line);
          expect(line).not.toMatch(/\s{2}|undefined|\[object/);
        }
  });

  it("never point at a control by its label: they say what to do in words", () => {
    // A box, a button or a bar to press or click is the page's, and a
    // voice or another app has none: the lines say what to do instead
    // ("say its name", "give me its address"). The facts filled in (a
    // Company's name, "Lantern Noodle Bar") are left out of the check.
    // The check itself finds what it is for.
    expect("type it in the address box").toMatch(CONTROLS.en);
    expect("Open it with the link below").toMatch(CONTROLS.en);
    expect("is open in a new tab").toMatch(CONTROLS.en);
    expect("Usa el botón de abajo").toMatch(CONTROLS.es);
    expect("Ábrela con el enlace").toMatch(CONTROLS.es);
    expect("Fes servir el botó de sota").toMatch(CONTROLS.ca);
    expect("en una pestanya nova").toMatch(CONTROLS.ca);
    expect("tapez-la dans la barre d'adresse").toMatch(CONTROLS.fr);
    expect("avec le lien ci-dessous").toMatch(CONTROLS.fr);
    const facts = SAMPLES_FACTS;
    for (const key of Object.keys(LINES) as LineKey[])
      for (const params of SAMPLES[key])
        for (const language of LANGUAGES) {
          const line = facts.reduce(
            (text, fact) => text.replaceAll(fact, ""),
            render(key)[language]!(params),
          );
          expect(line, `${key} (${language})`).not.toMatch(CONTROLS[language]);
        }
  });

  it("and neither do the demo's own words, which are English", () => {
    // Every string the demo's code writes, read from its source.
    const files = readdirSync(here).filter((file) =>
      /^(?:demo-[\w-]+|chat-demo)\.ts$/.test(file),
    );
    expect(files).toContain("demo-examples.ts");
    // Kept only to recognise answers stored before it was reworded.
    const stored = new Set([
      "The Company holds a change until you click Approve. ",
    ]);
    for (const file of files) {
      const source = ts.createSourceFile(
        file,
        readFileSync(path.join(here, file), "utf8"),
        ts.ScriptTarget.Latest,
      );
      const visit = (node: ts.Node) => {
        if (
          (ts.isStringLiteral(node) ||
            ts.isNoSubstitutionTemplateLiteral(node) ||
            ts.isTemplateHead(node) ||
            ts.isTemplateMiddle(node) ||
            ts.isTemplateTail(node)) &&
          !stored.has(node.text) &&
          // One word alone ("card") is matched in the User's message,
          // never a sentence the User reads.
          !/^\w+$/.test(node.text)
        )
          expect(node.text, file).not.toMatch(CONTROLS.en);
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
  });

  it("and neither do the notes on an unknown outcome, which the model or the User reads", () => {
    // What the model is told when it asks again for an operation whose
    // approval is out, and what the User reads under the Company's offer
    // and from the API: what is unknown and what they can do, in words.
    const op = {
      operation_id: "op_1",
      revision: "r1",
      terms: {},
      expires_at: "2026-01-01T00:00:00.000Z",
      state: "uncertain" as const,
    };
    // Every string these files write about an outcome that is unknown.
    const notes = [outcomeUnknown(op).note];
    for (const file of [
      "conversations.ts",
      "account.ts",
      "account-approvals.ts",
      "operation-store.ts",
    ]) {
      const visit = (node: ts.Node) => {
        // A template whole, with its facts left out.
        const text = ts.isTemplateExpression(node)
          ? node.head.text +
            node.templateSpans.map((s) => `… ${s.literal.text}`).join("")
          : ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
            ? node.text
            : undefined;
        if (text !== undefined && /(response|outcome) is unknown/.test(text))
          notes.push(text);
        ts.forEachChild(node, visit);
      };
      visit(ts.createSourceFile(file, sourceOf(file), ts.ScriptTarget.Latest));
    }
    expect(notes.length).toBeGreaterThan(4);
    for (const note of notes) expect(note).not.toMatch(CONTROLS.en);
    // Both ways out, every time: the same approval, or the User's word.
    for (const note of [
      outcomeUnknown(op).note,
      ...notes.filter((n) => /Retry|retry/.test(n)),
    ]) {
      expect(note).toMatch(/retry the same approval/i);
      expect(note).toMatch(/\bsay\b/);
    }
  });

  it("keep the facts they are given, exactly, in every language", () => {
    for (const language of LANGUAGES) {
      expect(
        say(language, "signInAsk", { ...lantern, request: "x y" }),
      ).toMatch(/Lantern Noodle Bar[\s\S]*x y/);
      expect(say(language, "performed", { ...lantern, ...what })).toContain(
        what.what,
      );
      expect(
        say(language, "swapAsk", {
          ...lantern,
          most: 6,
          remove: "Juniper Market",
          least: true,
        }),
      ).toMatch(/6[\s\S]*Juniper Market[\s\S]*Lantern Noodle Bar/);
      // What Iris can do there is in Iris's words: the topics, in order.
      expect(
        say(language, "canHelpWith", { ...lantern, topics: ["A1", "B2"] }),
      ).toMatch(/Lantern Noodle Bar[\s\S]*A1[\s\S]*B2/);
    }
  });
});
