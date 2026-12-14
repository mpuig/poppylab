/**
 * What waits for the User, across their conversations: proposals to
 * approve or decline, sign-ins under way or lost, and the questions the
 * agent asked that only the next message answers. A client lists these
 * as an inbox (`GET /api/v1/pending`), and the playground's page lists the
 * same for the conversation it shows from its own state.
 *
 * Each item says what it is in the agent's own words, made by fixed rules
 * from what the agent holds: never a Company's summary, never a token,
 * code or OAuth `state`. Each item is in the language of the conversation
 * it is in (`language.ts`, `card-words.ts`). Plain data and no I/O, safe
 * for a page to load; a stored run is read in `pending-runs.ts`.
 */
import { firstChange, proposalNoun, questionCents } from "./approval-question";
import { PENDING_WORDS } from "./card-words";
import type { Choice } from "./company-commands";
import type { Language } from "./language";
import {
  money,
  needsYou,
  type ReviewOperation,
} from "./operation-presentation";

/** A Company as an item names it: by origin, with its name. */
export type CompanyRef = { origin: string; name: string };

/** One thing that waits for the User. */
export type PendingItem = {
  /** The conversation it is in. */
  conversation: string;
  /**
   * `proposal`: a Company holds a change for the User's approval.
   * `signin`: a sign-in to finish, or to do again. `question`: the agent
   * asked, and the next message answers.
   */
  kind: "proposal" | "signin" | "question";
  /** The Company it is at, when it is at one. */
  company?: CompanyRef;
  /** What it is, in the agent's words: "Approve or decline the $88.00 change". */
  text: string;
  /** ISO 8601: when it stops waiting on its own, if it does. */
  expiresAt?: string;
  /** For a proposal: its ID and the revision to approve. */
  proposal?: { id: string; revision: string };
};

/**
 * A consent the agent asks for at a Company: the access, and the exact
 * permissions the Company named that the sign-in asks for besides.
 */
export type SignInAsk = {
  company: string;
  access: "read" | "write";
  scopes?: readonly string[];
};

/** The agent's question, as a page reads it from its buttons or a run holds it. */
export type OpenAsk =
  | { signin: SignInAsk }
  | { resume: string; until?: number }
  | { invitation: string }
  | { signout: string[] }
  | { which: true }
  | { removing: string[] }
  | { swapping: string[] }
  /** Whether to connect this Company, by its address and name. */
  | { connecting: CompanyRef }
  /** Whether to look at these Companies too, as well as the one chosen. */
  | { together: string[] };

/** What one Company of a conversation holds that can wait for the User. */
export type PendingCompany = {
  company: CompanyRef;
  operations: readonly ReviewOperation[];
  /** A sign-in under way there, until this time (ms). */
  signingIn?: number | true;
  /** Signed in there, and the Company takes the sign-in. */
  signedIn?: boolean;
  /** The Company no longer takes the sign-in: sign in again. */
  accessLost?: boolean;
};

/**
 * What a consent at a Company is, by where the User stands there and the
 * access it asks for: a sign-in, a sign-in again once the Company stopped
 * taking the one there was, change permission, or more access to read.
 * The agent's question, its button and the inbox's line all read it here,
 * so none of them says one thing while another asks for something else.
 */
export type ConsentKind = "signIn" | "again" | "write" | "access";
export function consentKind(
  at: { account: boolean; lost?: boolean },
  access: "read" | "write",
): ConsentKind {
  if (at.account && at.lost) return "again";
  if (access === "write") return "write";
  return at.account ? "access" : "signIn";
}

/** What a consent asks for, as the inbox says it. */
function signInText(
  ask: SignInAsk,
  at: PendingCompany | undefined,
  language: Language,
) {
  const words = PENDING_WORDS[language];
  const kind = consentKind(
    { account: !!(at?.signedIn || at?.accessLost), lost: !!at?.accessLost },
    ask.access,
  );
  return kind === "again"
    ? words.signInAgain
    : kind === "write"
      ? words.giveWrite
      : kind === "access"
        ? words.giveAccess
        : words.signIn;
}

/**
 * The agent's open question as a page reads it from the buttons under it:
 * what `pendingItems` lists for it, as a run that holds the question gives
 * it (`openAsk` in `pending-runs.ts`).
 */
export function askOfChoices(
  choices:
    | readonly {
        label?: string;
        answer: Choice["answer"] | object;
        connectOffer?: CompanyRef;
      }[]
    | undefined,
): OpenAsk | undefined {
  const answers = (choices ?? []).map(
    (c) => c.answer as Record<string, unknown>,
  );
  const signin = answers
    .map((a) => a.signin as Partial<SignInAsk> | undefined)
    .find(
      (s) =>
        typeof s?.company === "string" &&
        (s.access === "read" || s.access === "write"),
    );
  if (signin)
    return {
      signin: {
        company: signin.company!,
        access: signin.access!,
        ...(Array.isArray(signin.scopes) &&
        signin.scopes.every((s) => typeof s === "string")
          ? { scopes: signin.scopes }
          : {}),
      },
    };
  const resume = answers.find((a) => typeof a.resume === "string");
  if (resume) return { resume: resume.resume as string };
  const invited = answers.find(
    (a) => a.invitation && typeof a.invitation === "object",
  )?.invitation as { company?: string } | undefined;
  if (typeof invited?.company === "string")
    return { invitation: invited.company };
  const signout = answers.flatMap((a) =>
    typeof a.signout === "string" ? [a.signout] : [],
  );
  if (signout.length) return { signout };
  // Whether to remove a Company to make room for another.
  const swapping = answers.flatMap((a) => {
    const swap = a.swap as { remove?: unknown } | undefined;
    return typeof swap?.remove === "string" ? [swap.remove] : [];
  });
  if (swapping.length) return { swapping };
  const removing = answers.find((a) => Array.isArray(a.remove))?.remove;
  if (Array.isArray(removing)) return { removing: removing as string[] };
  const offer = choices?.find(
    ({ answer, connectOffer }) =>
      typeof connectOffer?.origin === "string" &&
      typeof connectOffer.name === "string" &&
      "connect" in answer &&
      answer.connect === connectOffer.origin,
  )?.connectOffer;
  if (offer) return { connecting: offer };
  if (answers.some((a) => typeof a.company === "string"))
    return { which: true };
  return undefined;
}

const iso = (ms: number) => new Date(ms).toISOString();

/**
 * "the $88.00 change", "the transfer", "the change of plan from Time of
 * use to Flat rate": one proposal, its Company aside.
 */
function proposalWords(op: ReviewOperation, language: Language) {
  const amount = questionCents(op);
  const currency = op.terms?.currency;
  const noun = proposalNoun(op);
  const words = PENDING_WORDS[language];
  const priced =
    amount !== undefined &&
    typeof currency === "string" &&
    /^[A-Z]{3}$/.test(currency);
  if (priced) return words.proposal(noun, money(amount, currency));
  // What the change is, in English only: its labels are the terms' own.
  const what =
    noun === "change" && language === "en" ? firstChange(op) : undefined;
  return what ? `the change of ${what}` : words.proposal(noun);
}

/** What a waiting proposal asks of the User, in the language. */
export function proposalText(op: ReviewOperation, language: Language = "en") {
  const words = PENDING_WORDS[language];
  return op.state === "uncertain"
    ? words.check(proposalWords(op, language))
    : words.approve(proposalWords(op, language));
}

/**
 * Everything that waits in one conversation: its proposals in the order
 * they came, then sign-ins, then the open question. An ask about a sign-in
 * already under way at that Company is listed once, as the sign-in; one
 * about signing in again where the Company no longer takes the sign-in,
 * once, as the ask. Each says what it is in the conversation's language,
 * and an ask for a consent what it asks for.
 */
export function pendingItems(
  conversation: string,
  companies: readonly PendingCompany[],
  ask: OpenAsk | undefined,
  now = Date.now(),
  language: Language = "en",
): PendingItem[] {
  const words = PENDING_WORDS[language];
  const items: PendingItem[] = [];
  for (const { company, operations } of companies)
    for (const op of operations)
      if (needsYou(op, now))
        items.push({
          conversation,
          kind: "proposal",
          company,
          text: proposalText(op, language),
          // An approval with an unknown outcome waits until it is known.
          ...(op.state === "proposed" ? { expiresAt: op.expires_at } : {}),
          proposal: { id: op.operation_id, revision: op.revision },
        });
  const signing = new Set<string>();
  for (const { company, signingIn, accessLost } of companies) {
    if (signingIn && (signingIn === true || signingIn > now)) {
      signing.add(company.origin);
      items.push({
        conversation,
        kind: "signin",
        company,
        text: words.finishSignIn,
        ...(signingIn !== true ? { expiresAt: iso(signingIn) } : {}),
      });
    } else if (
      accessLost &&
      !(ask && "signin" in ask && ask.signin.company === company.origin)
    )
      items.push({
        conversation,
        kind: "signin",
        company,
        text: words.signInAgain,
      });
  }
  const at = (origin: string) =>
    companies.find((c) => c.company.origin === origin)?.company;
  if (ask && "signin" in ask && !signing.has(ask.signin.company)) {
    const company = at(ask.signin.company);
    if (company)
      items.push({
        conversation,
        kind: "signin",
        company,
        text: signInText(
          ask.signin,
          companies.find((c) => c.company.origin === company.origin),
          language,
        ),
      });
  }
  if (ask && "resume" in ask && (ask.until === undefined || ask.until > now)) {
    const company = at(ask.resume);
    if (company)
      items.push({
        conversation,
        kind: "question",
        company,
        text: words.goOn,
        ...(ask.until !== undefined ? { expiresAt: iso(ask.until) } : {}),
      });
  }
  if (ask && "invitation" in ask) {
    const company = at(ask.invitation);
    if (company)
      items.push({
        conversation,
        kind: "question",
        company,
        text: words.invitation,
      });
  }
  if (ask && "signout" in ask) {
    const named = ask.signout.flatMap((origin) => at(origin) ?? []);
    items.push({
      conversation,
      kind: "question",
      ...(named.length === 1 ? { company: named[0]! } : {}),
      text: words.signOut,
    });
  }
  if (ask && "removing" in ask) {
    const named = ask.removing.flatMap((origin) => at(origin) ?? []);
    items.push({
      conversation,
      kind: "question",
      ...(named.length === 1 ? { company: named[0]! } : {}),
      text: words.remove,
    });
  }
  if (ask && "swapping" in ask) {
    const named = ask.swapping.flatMap((origin) => at(origin) ?? []);
    items.push({
      conversation,
      kind: "question",
      ...(named.length === 1 ? { company: named[0]! } : {}),
      text: words.swap,
    });
  }
  if (ask && "connecting" in ask)
    items.push({
      conversation,
      kind: "question",
      company: ask.connecting,
      text: words.connect,
    });
  if (ask && "together" in ask) {
    const named = ask.together.flatMap((origin) => at(origin) ?? []);
    items.push({
      conversation,
      kind: "question",
      ...(named.length === 1 ? { company: named[0]! } : {}),
      text: words.together,
    });
  }
  if (ask && "which" in ask)
    items.push({
      conversation,
      kind: "question",
      text: words.which,
    });
  return items;
}
