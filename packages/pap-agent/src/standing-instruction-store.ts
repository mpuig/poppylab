/**
 * Where the User's standing instructions are kept: with their agent user
 * (a visitor, or an agent account), one for each Company, and each bound
 * to the account at that Company it was set for.
 *
 * A Company never says which of its accounts a sign-in is for. Iris names
 * each sign-in's account itself (`Connection.companyAccount`): a new name
 * for every sign-in, kept only across one the Company's answers show to be
 * for the same account (`sign-in-callback.ts`). An instruction applies
 * where the sign-in's account is the one it was set for, and nowhere else:
 * a person who signs in at the same Company in the same browser with
 * another account never gets a change approved on someone else's rule.
 * Off, it stays kept, and the User confirms it again for the account they
 * are signed in with now.
 *
 * Kept in the agent user's bucket of the conversations' store, under
 * `instruction:<origin>`, at most `MAX_INSTRUCTIONS` of them, until the
 * User removes it or resets the demo data, or the bucket goes: in a Node
 * process, never; on Workers, once nothing has been written to the bucket
 * for eight days, as with its conversations. Beside each, under
 * `agent-approvals:<origin>`, the hour's approvals the agent sent on it,
 * in every conversation, for the hour's limits.
 */
import { opaqueId } from "./account-store";
import { companyName, originOf } from "./connections";
import { isAccountCompany } from "./deployment";
import { storage, type PutGuard } from "./run-backend";
import type { Connection, Run } from "./run-types";
import { parseInstruction, type Instruction } from "./standing-instructions";

/** One Company's instruction, as it is kept. */
export type StoredInstruction = Instruction & {
  /**
   * The account it was set or last confirmed for (`companyAccount`).
   * Absent for one this browser kept before instructions were kept here:
   * it was never confirmed for an account, so it applies to none.
   */
  companyAccount?: string;
  /** When it was set or last confirmed. */
  at: number;
};

/**
 * Whether the instruction applies at a Company now:
 * - `on`: set for the account this sign-in is for;
 * - `unconfirmed`: kept from this browser, never confirmed for an account;
 * - `other_account`: set for an account this sign-in isn't shown to be;
 * - `signed_out`: no sign-in there, so no account to apply it to.
 * Anything but `on` approves nothing until the User confirms it again.
 */
export type InstructionStatus =
  "on" | "unconfirmed" | "other_account" | "signed_out";

/** An instruction as a channel shows it: its limit and whether it applies. */
export type InstructionView = Instruction & {
  company: { origin: string; name: string };
  status: InstructionStatus;
};

const PREFIX = "instruction:";
const key = (origin: string) => `${PREFIX}${origin}`;
/**
 * The most instructions an agent user keeps: one for each Company the
 * agent may sign in to, which is a few. One more for a new Company is
 * refused (`TooManyInstructions`).
 */
export const MAX_INSTRUCTIONS = 20;

/** Thrown for a new instruction past `MAX_INSTRUCTIONS`. */
export class TooManyInstructions extends Error {
  constructor() {
    super("Too many standing instructions");
  }
}

/**
 * Thrown when other saves of the same instruction kept coming between
 * reading it and writing it: nothing was saved, and saving again works.
 */
export class InstructionConflict extends Error {
  readonly code = "instruction_conflict";
  constructor() {
    super("Instruction conflict");
    this.name = "InstructionConflict";
  }
}

/** Whether one more instruction, at a Company with none, would be too many. */
async function full(user: string, origin: string) {
  const kept = (await storage().list(user, PREFIX)).filter(
    ([, row]) => row.value !== null,
  );
  return (
    kept.length >= MAX_INSTRUCTIONS &&
    !kept.some(([name]) => name === key(origin))
  );
}

/** A kept instruction, checked as strictly as one sent to the server. */
function read(value: unknown): StoredInstruction | undefined {
  const instruction = parseInstruction(value);
  if (!instruction) return undefined;
  const v = value as Partial<StoredInstruction>;
  return {
    ...instruction,
    ...(typeof v.companyAccount === "string"
      ? { companyAccount: v.companyAccount }
      : {}),
    at: typeof v.at === "number" ? v.at : 0,
  };
}

/** The User's instruction at one Company, if they set one. */
export async function loadStandingInstruction(user: string, origin: string) {
  return read((await storage().get(user, key(origin)))?.value);
}

/** Sets, replaces or (with null) removes one Company's instruction. */
export async function saveStandingInstruction(
  user: string,
  origin: string,
  value: StoredInstruction | null,
) {
  const store = storage();
  const name = key(origin);
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await store.get(user, name);
    if (value === null && (!current || current.value === null)) return;
    if (
      value &&
      (!current || current.value === null) &&
      (await full(user, origin))
    )
      throw new TooManyInstructions();
    // Keep the row version when removing. Deleting the row would let a
    // replacement restart at version 1 and satisfy an old approval guard,
    // including one read from a legacy instruction with no generation ID.
    if (await store.put(user, name, value, current?.version ?? null)) return;
  }
  throw new InstructionConflict();
}

/**
 * Every Company's instruction removed, as a reset of the demo data does:
 * the rules were given for the old test customers' accounts.
 */
export async function clearStandingInstructions(user: string) {
  for (const [name, row] of await storage().list(user, PREFIX))
    if (row.value !== null)
      await saveStandingInstruction(user, name.slice(PREFIX.length), null);
  // The hour's record stays: a reset never widens the allowance.
}

/**
 * The instructions a browser kept before they were kept here, each taken
 * once: unconfirmed, so none applies until the User confirms it for the
 * account they are signed in with. Only a Company the agent may sign in
 * to is taken, and none past `MAX_INSTRUCTIONS`; one already kept here
 * for that Company stays as it is. Returns how many were taken.
 */
export async function importStandingInstructions(
  user: string,
  kept: unknown,
  now = Date.now(),
) {
  if (!kept || typeof kept !== "object") return 0;
  let taken = 0;
  for (const [address, value] of Object.entries(kept).slice(
    0,
    MAX_INSTRUCTIONS,
  )) {
    let origin: string;
    try {
      origin = new URL(address).origin;
    } catch {
      continue;
    }
    if (origin !== address || !isAccountCompany(origin)) continue;
    const instruction = parseInstruction(value);
    if (!instruction || (await full(user, origin))) continue;
    const store = storage();
    const name = key(origin);
    const current = await store.get(user, name);
    if (current && current.value !== null) continue;
    if (
      await store.put(
        user,
        name,
        { ...instruction, at: now },
        current?.version ?? null,
      )
    )
      taken++;
  }
  return taken;
}

/** Whether a kept instruction applies to this connection's sign-in now. */
export function instructionStatus(
  stored: Pick<StoredInstruction, "companyAccount">,
  connection: Pick<Connection, "accountToken" | "companyAccount">,
): InstructionStatus {
  if (!connection.accountToken || !connection.companyAccount)
    return "signed_out";
  if (!stored.companyAccount) return "unconfirmed";
  return stored.companyAccount === connection.companyAccount
    ? "on"
    : "other_account";
}

/**
 * The instruction that applies to this connection's sign-in, if one does:
 * the one the User set for the account it is for. The server reads it
 * here for every approval on it, never from the request.
 */
export async function activeInstruction(
  user: string | undefined,
  connection: Connection,
): Promise<Instruction | undefined> {
  return (await readInstructionAuthority(user, connection))?.instruction;
}

/** The exact stored generation whose terms were checked for a first approval. */
export async function readInstructionAuthority(
  user: string | undefined,
  connection: Connection,
): Promise<{ instruction: Instruction; guard: PutGuard } | undefined> {
  if (!user) return undefined;
  const name = key(originOf(connection));
  const row = await storage().get(user, name);
  const stored = read(row?.value);
  if (!row || !stored || instructionStatus(stored, connection) !== "on")
    return undefined;
  return {
    instruction: { maxCents: stored.maxCents, currency: stored.currency },
    guard: { key: name, version: row.version },
  };
}

/**
 * Each of the conversation's Companies the User has an instruction for,
 * with whether it applies to the sign-in there now.
 */
export async function standingInstructionsView(
  user: string | undefined,
  run: Run,
): Promise<InstructionView[]> {
  if (!user) return [];
  const views: InstructionView[] = [];
  for (const connection of run.connections) {
    const origin = originOf(connection);
    const stored = await loadStandingInstruction(user, origin);
    if (!stored) continue;
    views.push({
      company: { origin, name: companyName(connection) },
      maxCents: stored.maxCents,
      currency: stored.currency,
      status: instructionStatus(stored, connection),
    });
  }
  return views;
}

/**
 * Sets the instruction at this connection's Company for the account its
 * sign-in is for, or removes it (null). Setting the same limit again is
 * how the User confirms an instruction that is off. A sign-in kept from
 * before sign-ins were named gets its name now.
 */
export async function setStandingInstruction(
  user: string,
  connection: Connection,
  instruction: Instruction | null,
  now = Date.now(),
) {
  const origin = originOf(connection);
  if (!instruction) return saveStandingInstruction(user, origin, null);
  connection.companyAccount ??= opaqueId();
  await saveStandingInstruction(user, origin, {
    ...instruction,
    companyAccount: connection.companyAccount,
    at: now,
  });
}

// ---- The hour's agent approvals --------------------------------------------

/** Where the hour's agent approvals at a Company are kept, beside its rule. */
const AGENT_APPROVALS = "agent-approvals:";
const HOUR = 3_600_000;
/**
 * One approval the agent sent on the User's instruction, or is sending.
 * `id` names one taken before it was sent (`reserveAgentApproval`), so it
 * can be given back.
 */
export type AgentApproval = { at: number; cents: number; id?: string };

/** The record's approvals still within the hour. */
function withinHour(value: unknown, now: number): AgentApproval[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((a: Partial<AgentApproval>) =>
    typeof a?.at === "number" &&
    typeof a.cents === "number" &&
    Number.isFinite(a.at) &&
    Number.isInteger(a.cents) &&
    // A time in the future cannot be trusted to expire: it counts.
    a.at > now - HOUR
      ? [
          {
            at: a.at,
            cents: a.cents,
            ...(typeof a.id === "string" ? { id: a.id } : {}),
          },
        ]
      : [],
  );
}

/** Writes the hour's record if it is still at `version`, kept an hour. */
const putApprovals = (
  user: string,
  name: string,
  next: AgentApproval[],
  version: number | null,
  now: number,
) =>
  storage().put(
    user,
    name,
    next,
    version,
    Math.max(now, ...next.map((a) => a.at)) + HOUR,
  );

/**
 * Takes one of the hour's places at a Company for an agent approval
 * before it is sent, in one compare-and-set with the check of the hour's
 * limits, so two conversations of the User's can't both take the last
 * one. Answers the place's `id`, or which limit holds it back.
 */
export async function reserveAgentApproval(
  user: string,
  origin: string,
  cents: number,
  limits: { count: number; cents: number },
  now = Date.now(),
): Promise<{ id: string } | "count" | "total"> {
  const name = `${AGENT_APPROVALS}${origin}`;
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await storage().get(user, name);
    const recent = withinHour(current?.value, now);
    if (recent.length >= limits.count) return "count";
    if (recent.reduce((sum, a) => sum + a.cents, 0) + cents > limits.cents)
      return "total";
    const id = opaqueId();
    const next = [...recent, { at: now, cents, id }].slice(-20);
    if (await putApprovals(user, name, next, current?.version ?? null, now))
      return { id };
  }
  throw new Error("Approval record conflict");
}

/**
 * Gives back a place `reserveAgentApproval` took, when the Company's
 * answer shows the approval wasn't performed (declined, or refused before
 * performing). One whose outcome is unknown keeps it.
 */
export async function releaseAgentApproval(
  user: string,
  origin: string,
  id: string,
  now = Date.now(),
) {
  const name = `${AGENT_APPROVALS}${origin}`;
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await storage().get(user, name);
    const recent = withinHour(current?.value, now);
    if (!current || !recent.some((a) => a.id === id)) return;
    const next = recent.filter((a) => a.id !== id);
    if (await putApprovals(user, name, next, current.version, now)) return;
  }
  // Kept: the hour's limits then count one approval too many, never one
  // too few.
}

/**
 * The approvals the agent sent in the last hour on the User's instructions
 * at one Company, in every conversation of theirs: what the hour's limits
 * count (`auto-approval.ts`), so a client that skips the page's own count
 * can't spread them over several conversations.
 */
export async function recentAgentApprovals(
  user: string | undefined,
  origin: string,
  now = Date.now(),
): Promise<AgentApproval[]> {
  if (!user) return [];
  return withinHour(
    (await storage().get(user, `${AGENT_APPROVALS}${origin}`))?.value,
    now,
  );
}

/** One more approval sent, performed or possibly performed, kept an hour. */
export async function recordAgentApproval(
  user: string,
  origin: string,
  approval: AgentApproval,
  now = Date.now(),
) {
  const store = storage();
  const name = `${AGENT_APPROVALS}${origin}`;
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await store.get(user, name);
    const next = [...withinHour(current?.value, now), approval].slice(-20);
    if (await putApprovals(user, name, next, current?.version ?? null, now))
      return;
  }
  throw new Error("Approval record conflict");
}
