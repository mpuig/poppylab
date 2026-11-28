import { isLocalCompany, LOCAL_ORIGINS } from "@poppy-lab/pap-core";
import type { AgentStep } from "@poppy-lab/pap-agent/agent-steps";
import { isSandbox } from "@poppy-lab/pap-agent/company-policy";
import { DEMO_SUGGESTIONS } from "@poppy-lab/pap-agent/demo-examples";
import type { ProposalRef } from "@poppy-lab/pap-agent/approval-question";
import type { TranscriptEntry } from "@poppy-lab/pap-agent/transcript";

// Inlined at build time: local Companies in development, poppylab.dev when deployed.
export const exampleUrl =
  process.env.NEXT_PUBLIC_JUNIPER_URL ?? LOCAL_ORIGINS.juniper;
export const lanternUrl =
  process.env.NEXT_PUBLIC_LANTERN_URL ?? LOCAL_ORIGINS.lantern;
export const harborlineUrl =
  process.env.NEXT_PUBLIC_HARBORLINE_URL ?? LOCAL_ORIGINS.harborline;
export const northwindUrl =
  process.env.NEXT_PUBLIC_NORTHWIND_URL ?? LOCAL_ORIGINS.northwind;
export const fernwickUrl =
  process.env.NEXT_PUBLIC_FERNWICK_URL ?? LOCAL_ORIGINS.fernwick;
/** Shows the sign-in control; the server decides (PAP_ACCOUNT_ORIGINS). */
export const accountCompany = (origin: string) =>
  isLocalCompany(origin) ||
  isSandbox(origin) ||
  [exampleUrl, lanternUrl, harborlineUrl, northwindUrl, fernwickUrl].some(
    (u) => new URL(u).origin === origin,
  );

/**
 * The lab's five Companies, for the cards a new conversation starts from and
 * the requests the chat suggests, which are the agent core's
 * (`DEMO_SUGGESTIONS`: `open` needs no account, `account` reads one, `ask`
 * changes it, and `demoChange` says demo mode can prepare that change).
 * `brand` is the leading colour of the Company's own website, as on the
 * home's cards (`site-chrome.tsx`): the mark that tells its messages, its
 * proposals and its lines apart from another Company's.
 */
export const labCompanies = [
  {
    url: exampleUrl,
    sector: "Grocery",
    name: "Juniper Market",
    brand: "#17342b",
    people: "Elena or Robin",
    ...DEMO_SUGGESTIONS.juniper,
  },
  {
    url: lanternUrl,
    sector: "Restaurant",
    name: "Lantern Noodle Bar",
    brand: "#c62f1e",
    people: "Elena or Robin",
    ...DEMO_SUGGESTIONS.lantern,
  },
  {
    url: harborlineUrl,
    sector: "Bank",
    name: "Harborline Bank",
    brand: "#073b5c",
    people: "Elena or Robin",
    ...DEMO_SUGGESTIONS.harborline,
  },
  {
    url: northwindUrl,
    sector: "Airline",
    name: "Northwind Air",
    brand: "#1d6882",
    people: "Elena or Robin",
    ...DEMO_SUGGESTIONS.northwind,
  },
  {
    url: fernwickUrl,
    sector: "Utility",
    name: "Fernwick Power & Light",
    brand: "#2c5a41",
    people: "Elena or Robin",
    ...DEMO_SUGGESTIONS.fernwick,
  },
] as const;
export const labCompany = (url: string | undefined) => {
  if (!url) return undefined;
  try {
    const origin = new URL(url).origin;
    return labCompanies.find((c) => new URL(c.url).origin === origin);
  } catch {
    return undefined;
  }
};

export type View = "run" | "inspect" | "identity" | "history";
/** A Company as the server names it to the page: by origin, with its name. */
export type CompanyRef = { origin: string; name: string };
/**
 * A button under an answer of Iris's own. It sends `answer` as it came,
 * never `label` as words: a Company's name is text the Company supplies.
 */
export type Choice = { label: string; answer: Record<string, unknown> };
export type Message = {
  /**
   * `Own` is the agent's own words about the conversation (connecting or
   * removing a Company, asking which one a request is for), from no
   * Company; `Agent` and `Demo` answer a turn with a Company. No role
   * carries the agent's name, which is configuration.
   */
  role: "You" | "Agent" | "Demo" | "Error" | "Company" | "Own";
  text: string;
  /** The Company the answer, the content or the failed turn came from. */
  from?: CompanyRef;
  /**
   * An answer to a turn that used several Companies: each of them, in
   * the order it used them. `from` is the one it ended at.
   */
  using?: CompanyRef[];
  /** Iris's buttons, for the person to answer with. */
  choices?: Choice[];
  /**
   * The proposals that arrived with this message: their cards follow it
   * in the transcript, and stay there once decided (`transcript-items.ts`).
   */
  proposals?: ProposalRef[];
  /**
   * A page for the person to open themselves: a Company's sign-in, when
   * the browser kept its tab from opening. The page's own, never kept.
   */
  link?: { href: string; label: string; target: string };
  /** A Company message (§8): who wrote it, its data and a short note. */
  author?: string;
  data?: string;
  note?: string;
  /** What Iris did to produce this answer, for Agent and Demo messages. */
  steps?: AgentStep[];
  /** §8.10: said in the User's Direct Conversation with the Company. */
  direct?: boolean;
  /**
   * Company content that Iris's answer right before it was made from: the
   * Company's own words, shown folded under the answer, on demand (§10.1).
   */
  original?: true;
  /**
   * Shown with an earlier sign-in at this Company, which a later one
   * wasn't shown to continue: the page says so on it.
   */
  earlier?: CompanyRef;
  /** Iris's question to go on, no longer asked: a muted line. */
  noLongerAsked?: true;
  /** Iris's question to go on that a newer one replaced: not shown. */
  replaced?: true;
  /**
   * An answer still being written, by the ID its sentences come under:
   * the turn's answer takes its place when it comes (`answer-events.ts`).
   */
  streaming?: string;
};
/**
 * A turn of a transcript stored before it kept what the page showed: the
 * notes written for the model stood in for the User's own direct lines and
 * buttons, and the line that tells the model how an approval ended was kept
 * as an answer of Iris's. Ended conversations are kept for seven days, so
 * these lines are still read for that long after the change.
 */
function earlierTurn(m: Omit<TranscriptEntry, "using">): Message[] | undefined {
  if (m.role === "user") {
    const direct =
      /^\((?:Said|Written) to .+? directly, without Iris(?:; it may not have been sent)?\) /.exec(
        m.content,
      );
    if (direct)
      return [
        { role: "You", text: m.content.slice(direct[0].length), direct: true },
      ];
    // Accept, decline and leave were buttons: Iris's next line says it.
    if (
      /^\(Direct conversation with .+: (accept|decline|close)\)$/.test(
        m.content,
      )
    )
      return [];
  }
  if (
    m.role === "assistant" &&
    m.content ===
      "(No reply from Iris: the user was talking with the Company directly.)"
  )
    return [];
  // The page showed an approval's outcome on the operation's entry only.
  // An answer of Iris's to the User has steps; this line never had any.
  if (
    m.role === "assistant" &&
    !m.steps &&
    /^(Company operation succeeded: |Company declined the approval; nothing was performed\. |The Company declined the approval Iris sent on the user's standing instruction; nothing was performed, )/.test(
      m.content,
    )
  )
    return [];
  return undefined;
}

/**
 * A model's answer first, and the Company content it was made from after
 * it, folded (`original`): a Company's agent's own messages of a turn,
 * which came before the answer, no longer stand between the User's line
 * and the answer. They stay, marked as the Company's, for the User to
 * open. A demo answer says the reply is shown above it: there the order
 * stays. A Direct Conversation's lines are the conversation itself: as
 * they came. A Company's request with a note of the page's (an invitation
 * to talk) follows the answer, open: it asks the User something.
 */
export function answerFirst(messages: readonly Message[]): Message[] {
  const out: Message[] = [];
  let i = 0;
  while (i < messages.length) {
    let end = i;
    while (
      end < messages.length &&
      messages[end]!.role === "Company" &&
      !messages[end]!.direct
    )
      end++;
    const answer = messages[end];
    if (end > i && answer?.role === "Agent") {
      out.push(
        answer,
        ...messages
          .slice(i, end)
          .map((m) => (m.note ? m : { ...m, original: true as const })),
      );
      i = end + 1;
      continue;
    }
    out.push(...messages.slice(i, Math.max(end, i + 1)));
    i = Math.max(end, i + 1);
  }
  return out;
}

/**
 * A Company's message the page shows already, said again word for word
 * (its agent's introduction on each turn): the page shows it once. The
 * conversation keeps it, and so does what any other client reads.
 */
export function shownBefore(messages: readonly Message[], index: number) {
  const m = messages[index];
  if (!m || m.role !== "Company" || m.direct || m.note || !m.text) return false;
  return messages
    .slice(0, index)
    .some(
      (e) =>
        e.role === "Company" &&
        !e.direct &&
        e.author === m.author &&
        e.text === m.text,
    );
}

/**
 * The server's transcript as the messages the page showed: the User's
 * words, Company content with its author, and each answer with its label,
 * steps and data.
 */
export const historyToMessages = (
  history:
    | Array<
        Omit<TranscriptEntry, "using"> & {
          from?: CompanyRef;
          using?: CompanyRef[];
        }
      >
    | undefined,
): Message[] =>
  answerFirst(
    (history ?? []).flatMap((m): Message[] => {
      const earlier = earlierTurn(m);
      if (earlier) return earlier;
      // Kept from an earlier sign-in at its Company (`keepEarlierSignIn`).
      const signIn = m.earlier && m.from ? { earlier: m.from } : {};
      const direct = { ...(m.direct ? { direct: true } : {}), ...signIn };
      const data = m.data ? { data: m.data } : {};
      const from = m.from ? { from: m.from } : {};
      if (m.role === "company")
        return [
          {
            role: "Company",
            author: m.author ?? "Company",
            text: m.content,
            ...data,
            ...(m.note ? { note: m.note } : {}),
            ...direct,
            ...from,
          },
        ];
      if (m.role === "user")
        return [{ role: "You", text: m.content, ...direct }];
      return [
        {
          role: m.demo ? "Demo" : "Agent",
          text: m.content,
          ...signIn,
          ...data,
          ...(m.steps?.length ? { steps: m.steps } : {}),
          // An answer to a turn with a Company has its steps. One without
          // any is Iris's own line about the conversation (it connected or
          // removed a Company, or asked which one), which no Company wrote,
          // though it is kept as being about one.
          ...(m.demo || m.steps?.length ? from : {}),
          // A turn with several Companies names each.
          ...(m.using?.length ? { using: m.using } : {}),
          // Its buttons, while it is the last thing said.
          ...(m.choices?.length ? { choices: m.choices } : {}),
          // The proposals it brought, whose cards follow it.
          ...(m.proposals?.length ? { proposals: m.proposals } : {}),
          ...(m.noLongerAsked ? { noLongerAsked: true as const } : {}),
          ...(m.replaced ? { replaced: true as const } : {}),
        },
      ];
    }),
  );
