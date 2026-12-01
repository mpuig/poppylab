/**
 * What the page reads of a message before it sends it, with the agent
 * core's own rules (`typed-answers.ts`): a "yes" to Iris's question about
 * a sign-in, which has to open the Company's tab in the same keystroke (a
 * browser opens a tab only then), and whether a message needs a model at
 * all, so that a command or a scripted example never waits for the free
 * model's browser check. Everything else the server reads. Plain data.
 */
import { named } from "@poppy-lab/pap-agent/approval-question";
import { accountCommand } from "@poppy-lab/pap-agent/account-command";
import type { Nameable } from "@poppy-lab/pap-agent/company-names";
import { connectCommand } from "@poppy-lab/pap-agent/connect-command";
import {
  approvalUnasked,
  readApproval,
  SAYS_YES,
  yesOrNo,
} from "@poppy-lab/pap-agent/typed-answers";
import type { Choice, Message } from "./companies";
import type { CompanyState } from "./company-state";

/** A sign-in the page opens: at a Company, for read or change access. */
export type SignIn = { company: string; access: "read" | "write" };

/**
 * Iris's question, while it is the last thing said: its buttons. It is
 * Iris's own line when the chat's answer brings it, and an answer of
 * Iris's when it comes from the server's history (after a sign-in
 * completes, or a reload); both are the same question.
 */
export function openQuestion(messages: readonly Message[] | undefined) {
  const last = messages?.at(-1);
  return (last?.role === "Own" || last?.role === "Agent") &&
    last.choices?.length
    ? last.choices
    : undefined;
}

/** The sign-in a button opens, if it is a sign-in button. */
export function signInOf(choice: Pick<Choice, "answer">): SignIn | undefined {
  const asked = choice.answer.signin as Partial<SignIn> | undefined;
  return asked &&
    typeof asked.company === "string" &&
    (asked.access === "read" || asked.access === "write")
    ? { company: asked.company, access: asked.access }
    : undefined;
}

/**
 * A typed "yes" to Iris's question about one sign-in: the sign-in to open
 * now, in this keystroke. Nothing for any other words or question: those
 * go to the server, which reads them the same way.
 */
export function signInAnswer(
  text: string,
  messages: readonly Message[],
): SignIn | undefined {
  const choices = openQuestion(messages);
  if (choices?.length !== 1) return undefined;
  const signIn = signInOf(choices[0]!);
  if (!signIn) return undefined;
  if (yesOrNo(text, SAYS_YES.signin, [], { persona: true }) === "yes")
    return signIn;
  // "request change permission", "dame acceso", "sign in", naming no
  // Company: the same answer, in so many words (the server reads them so).
  const command = accountCommand(text, []);
  return command && command.verb !== "signout" ? signIn : undefined;
}

/**
 * The answer to send at once after a sign-in completes: Iris said it goes
 * on with a read the User asked for (`goOn.auto`), as the last thing said,
 * with its button still there. Nothing otherwise: a change still asks.
 */
export function autoGoOn(history: unknown): Choice["answer"] | undefined {
  if (!Array.isArray(history)) return undefined;
  const last: unknown = history.at(-1);
  if (!last || typeof last !== "object") return undefined;
  const entry = last as {
    role?: unknown;
    goOn?: { auto?: unknown };
    choices?: Choice[];
  };
  if (entry.role !== "assistant" || entry.goOn?.auto !== true) return undefined;
  return entry.choices?.find((c) => "resume" in c.answer)?.answer;
}

/**
 * The buttons still worth pressing: one that decides a proposal, or
 * leaves it waiting, goes once the proposal no longer waits at that
 * revision (its card or a standing instruction decided it, or it ran out).
 */
export function liveChoices(
  choices: readonly Choice[],
  companies: readonly CompanyState[],
  now = Date.now(),
) {
  return choices.filter((choice) => {
    const ref = (choice.answer.approve ??
      choice.answer.decline ??
      choice.answer.wait) as
      { company?: string; proposal?: string; revision?: string } | undefined;
    if (!ref) return true;
    const op = companies
      .find((c) => c.origin === ref.company)
      ?.operations.find((o) => o.operation_id === ref.proposal);
    return (
      !!op &&
      op.revision === ref.revision &&
      op.state === "proposed" &&
      Date.parse(op.expires_at) > now
    );
  });
}

/** The proposals a question's buttons decide, as an answer can name them. */
function asked(choices: readonly Choice[], companies: readonly CompanyState[]) {
  const seen = new Set<string>();
  return choices.flatMap((choice) => {
    const ref = (choice.answer.approve ?? choice.answer.decline) as
      { company?: string; proposal?: string } | undefined;
    const key = `${ref?.company} ${ref?.proposal}`;
    if (!ref || seen.has(key)) return [];
    seen.add(key);
    const company = companies.find((c) => c.origin === ref.company);
    const op = company?.operations.find((o) => o.operation_id === ref.proposal);
    return company && op ? [named(op, [company.name])] : [];
  });
}

/** The proposals that wait at the Companies, as an answer can name them. */
function waitingNamed(companies: readonly CompanyState[], now = Date.now()) {
  return companies.flatMap((company) =>
    company.operations
      .filter(
        (op) => op.state === "proposed" && Date.parse(op.expires_at) > now,
      )
      .map((op) => named(op, [company.name])),
  );
}

/**
 * Whether the typed message can be answered without a model: one of
 * Iris's own commands ("connect with Lantern", "sign out of Harborline"),
 * or an answer to the question Iris just asked. A demo example typed is
 * for the model: only its button runs the script. The server decides
 * the same way; this only spares the wait for the browser check.
 *
 * A message that only thanks or acknowledges is no longer one of them:
 * the model's reading of the message says so now, so it waits for the
 * browser check like any other.
 */
export function typedWithoutModel(
  text: string,
  known: {
    messages: readonly Message[];
    companies: readonly CompanyState[];
    lab: readonly Nameable[];
  },
) {
  const connected = known.companies.map((c) => ({ url: c.url, name: c.name }));
  if (accountCommand(text, connected)) return true;
  const command = connectCommand(text, { connected, catalog: known.lab });
  if (command && (!("rest" in command) || !command.rest)) return true;
  const choices = openQuestion(known.messages);
  if (!choices) {
    // A decision in so many words on a proposal that waits, or a bare yes
    // to one after words that asked nothing (asked about, never acted
    // on). The agent's last words, as the server reads them
    // (`endedAsking`).
    const waiting = waitingNamed(known.companies);
    if (!waiting.length) return false;
    const last = [...known.messages]
      .reverse()
      .find((m) => m.role === "Agent" || m.role === "Own" || m.role === "Demo");
    const asking = !!last && /[?？¿]/.test(last.text ?? "");
    const which = waiting.length > 1;
    return (
      readApproval(text, waiting, which, { unasked: true }) !== undefined ||
      (!asking && approvalUnasked(text, waiting, which) !== undefined)
    );
  }
  const proposals = asked(choices, known.companies);
  if (proposals.length) {
    const read = readApproval(text, proposals, proposals.length > 1);
    // A decline that asks for more besides goes on to the model.
    return read !== undefined && !("decision" in read && read.rest);
  }
  // Go on with a request: that one needs the model, unless it is a no.
  if (choices.some((c) => "resume" in c.answer)) return yesOrNo(text) === "no";
  return yesOrNo(text, Object.values(SAYS_YES).flat()) !== undefined;
}
