import { createHash } from "node:crypto";
import { types } from "node:util";
import { hasNeed } from "./account-needs";
import { originOf } from "./connections";
import type { Connection, Run, Turn } from "./run-types";

const MAX_NODES = 256;
const MAX_DEPTH = 8;
const MAX_VALUES = 16;
const MAX_READS = 4;
const MAX_TURNS = 16;
const MAX_ANSWER = 12_000;
const MAX_ACCOUNTS = 8;

// Reserved control/transport fields, not service-specific fact names.
const envelope =
  /^(?:errors?|errordescription|iserror|operation(?:id)?|approvalrequired|terms|sent|reads|switched|suggested)$/;
const privateField =
  /^(?:metadata|meta|headers?|links|page|pagination|nextoffset|request|authorization|credentials?|pass(?:word|code)|pin|otp|cvv|cvc|accountnumber|cardnumber|ssn|apikey|privatekey|secret|clientsecret|(?:access|refresh|id|bearer|session|account)?token|cookie|setcookie|status(?:code)?|revision)$/;
const fieldName = (key: string) => key.toLowerCase().replace(/[^a-z0-9]/g, "");
const safeNumber = (value: unknown): value is number =>
  typeof value === "number" && Math.abs(value) <= Number.MAX_SAFE_INTEGER;

function readEvidence(output: unknown) {
  const values = new Set<number>();
  const active = new Set<object>();
  let nodes = MAX_NODES;
  let scalar = Number.isSafeInteger(output);

  function walk(value: unknown, depth: number): boolean {
    if (--nodes < 0 || depth > MAX_DEPTH) return false;
    if (typeof value === "number") {
      if (safeNumber(value) && values.size < MAX_VALUES) values.add(value);
      return true;
    }
    if (
      value === null ||
      typeof value === "string" ||
      typeof value === "boolean"
    )
      return true;
    if (typeof value !== "object" || types.isProxy(value) || active.has(value))
      return false;
    const array = Array.isArray(value);
    const prototype: unknown = Object.getPrototypeOf(value);
    if (
      array
        ? prototype !== Array.prototype
        : prototype !== Object.prototype && prototype !== null
    )
      return false;
    if (array && value.length > nodes) return false;
    const keys = Reflect.ownKeys(value);
    if (
      keys.length > nodes + Number(array) ||
      (array && keys.length !== value.length + 1)
    )
      return false;
    active.add(value);
    for (const key of keys) {
      if (array && key === "length") continue;
      if (
        typeof key !== "string" ||
        key.length > 256 ||
        (array && (!/^(?:0|[1-9]\d*)$/.test(key) || +key >= value.length))
      )
        return false;
      const field = Object.getOwnPropertyDescriptor(value, key);
      if (!field?.enumerable || !Object.hasOwn(field, "value")) return false;
      const child: unknown = field.value;
      const label = fieldName(key);
      // Errors and operation/control envelopes are not partly successful reads.
      if (
        envelope.test(label) ||
        ((label === "status" || label === "statuscode") &&
          typeof child === "number" &&
          child >= 400 &&
          child <= 599) ||
        ((label === "ok" || label === "success") && child === false)
      )
        return false;
      if (privateField.test(label)) {
        if (--nodes < 0) return false;
        continue;
      }
      if (!walk(child, depth + 1)) return false;
      if (!depth && !array && keys.length === 1)
        scalar = Number.isSafeInteger(child);
    }
    active.delete(value);
    return true;
  }

  if (!walk(output, 0)) return { values: [], scalar: false };
  return { values: [...values], scalar };
}

/** Numeric leaves of a successful Native read, never coerced from text. */
export function evidenceValues(output: unknown): number[] {
  return readEvidence(output).values;
}

type Observation = {
  origin: string;
  tool: string;
  at: number;
  values: number[];
  scalar: boolean;
};

/** Private, sealed along with its exact history turn; no raw output or grant. */
export type NativeReadEvidence = {
  binding: string;
  reads: Observation[];
};

// Display matching is intentionally literal, not parsing localized/grouped
// quantities or picking out substrings of IDs, decimals or signed numbers.
function displayedNumbers(content: string) {
  return new Set(
    content.match(
      /(?<![\p{L}\p{N}_.+\-−])[+\-−]?\d+(?:[.,'’\u00a0\u202f]\d+)*(?:[eE][+-]?\d+)?(?![\p{L}\p{N}_+\-−]|[.,'’\u00a0\u202f]\d)/gu,
    ) ?? [],
  );
}

function binding(run: Run, turn: Turn) {
  const origin = turn.company;
  if (
    !run.visitor ||
    run.archived ||
    !(Date.now() < run.expires) ||
    turn.role !== "assistant" ||
    turn.direct ||
    turn.outcome ||
    turn.summary ||
    !origin ||
    !turn.content ||
    turn.content.length > MAX_ANSWER ||
    !turn.accounts?.includes(origin) ||
    turn.accounts.length > MAX_ACCOUNTS
  )
    return;
  const grants = [];
  for (const accountOrigin of turn.accounts) {
    const matches = run.connections.filter(
      (c) => originOf(c) === accountOrigin,
    );
    const connection = matches[0];
    if (
      matches.length !== 1 ||
      !connection?.company ||
      !connection.incarnation ||
      !connection.companyAccount ||
      !connection.accountToken ||
      connection.auth ||
      connection.accountUnavailable ||
      hasNeed(connection) ||
      !connection.scopes?.trim() ||
      !Number.isSafeInteger(connection.consentVersion)
    )
      return;
    grants.push([
      accountOrigin,
      connection.incarnation,
      connection.companyAccount,
      connection.scopes,
      connection.consentVersion,
    ]);
  }
  // Bind stable local identity like native-workspace, not refresh/access tokens.
  return createHash("sha256")
    .update(
      JSON.stringify([
        run.visitor,
        run.epoch,
        run.memoryGeneration,
        run.selectionGeneration,
        origin,
        turn.content,
        grants,
      ]),
    )
    .digest("base64url");
}

/** Called only for actual selected read results immediately after recordTurn. */
export function rememberEvidence(
  run: Run,
  at: Connection,
  results: readonly { tool: string; output: unknown }[],
): void {
  const turn = run.history.at(-1);
  const origin = originOf(at);
  if (
    !turn ||
    turn.company !== origin ||
    !run.connections.includes(at) ||
    !URL.canParse(at.url) ||
    !/^https?:\/\//.test(origin)
  )
    return;
  // A read refusal can reveal lost rights without changing the saved grant.
  // Drop before the answer path consumes the turn-local permission signal.
  if (hasNeed(at)) {
    for (const entry of run.history)
      if (entry.accounts?.includes(origin)) delete entry.nativeReadEvidence;
    return;
  }
  const key = binding(run, turn);
  if (!key) return;
  const displayed = displayedNumbers(turn.content);
  if (!displayed.size) return;
  const observedAt = Date.now();
  const reads: Observation[] = [];
  for (const { tool, output } of results.slice(0, MAX_READS)) {
    if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(tool)) continue;
    const { values, scalar } = readEvidence(output);
    const shown = values.filter((value) => displayed.has(String(value)));
    if (shown.length)
      reads.push({ origin, tool, at: observedAt, values: shown, scalar });
  }
  if (!reads.length) return;
  turn.nativeReadEvidence = { binding: key, reads };
  let kept = 0;
  for (let i = run.history.length - 1; i >= 0; i--) {
    const entry = run.history[i]!;
    if (entry.nativeReadEvidence && ++kept > MAX_TURNS)
      delete entry.nativeReadEvidence;
  }
}

/** The model attempt's exact surviving assistant turns, not text lookalikes. */
export function retainedEvidence(
  run: Run,
  history: readonly Turn[],
): Observation[] {
  const current = new Set(run.history);
  const reads: Observation[] = [];
  let kept = 0;
  for (let i = history.length - 1; i >= 0 && kept < MAX_TURNS; i--) {
    const turn = history[i]!;
    const evidence = turn.nativeReadEvidence;
    if (
      !evidence ||
      !current.delete(turn) ||
      binding(run, turn) !== evidence.binding
    )
      continue;
    kept++;
    reads.unshift(
      ...evidence.reads.map((read) => ({ ...read, values: [...read.values] })),
    );
  }
  return reads;
}
