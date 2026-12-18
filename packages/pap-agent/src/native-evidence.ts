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
const displayField = /^[\p{L}_][\p{L}\p{M}_-]{0,47}$/u;
const validSourceRef = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9_-]{43}$/.test(value);
const safeNumber = (value: unknown): value is number =>
  typeof value === "number" && Math.abs(value) <= Number.MAX_SAFE_INTEGER;

export function allowedEvidenceField(key: string) {
  const label = fieldName(key);
  return (
    !!key &&
    key.length <= 256 &&
    !["__proto__", "constructor", "prototype"].includes(key) &&
    !privateField.test(label) &&
    !envelope.test(label)
  );
}

function readEvidence(output: unknown, structured = false) {
  const values = new Set<number>();
  const active = new Set<object>();
  let nodes = MAX_NODES;
  let scalar = Number.isSafeInteger(output);
  const dates: { field: string; value: string }[] = [];

  function walk(value: unknown, depth: number): boolean {
    if (--nodes < 0 || depth > MAX_DEPTH) return false;
    if (structured && typeof value === "string" && value.length > 16_000)
      return false;
    if (typeof value === "number") {
      if (structured && !Number.isFinite(value)) return false;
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
        // Nested textual terms can describe an unrelated item. They remain
        // unselectable, and a root or structured terms envelope still fails.
        (envelope.test(label) &&
          !(
            structured &&
            depth > 0 &&
            label === "terms" &&
            typeof child === "string"
          )) ||
        ((label === "status" || label === "statuscode") &&
          typeof child === "number" &&
          child >= 400 &&
          child <= 599) ||
        ((label === "ok" || label === "success") && child === false)
      )
        return false;
      if (!structured && privateField.test(label)) {
        if (--nodes < 0) return false;
        continue;
      }
      if (
        !depth &&
        !array &&
        typeof child === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(child) &&
        displayField.test(key) &&
        Number.isFinite(Date.parse(child)) &&
        new Date(child).toISOString().startsWith(child)
      )
        dates.push({ field: key, value: child });
      if (!walk(child, depth + 1)) return false;
      if (!depth && !array && keys.length === 1)
        scalar = Number.isSafeInteger(child);
    }
    active.delete(value);
    return true;
  }

  if (!walk(output, 0))
    return { valid: false, values: [], scalar: false, dates: [] };
  return { valid: true, values: [...values], scalar, dates };
}

/** Validate every descriptor (including skipped private subtrees) before
 * serializing, so even an oversized response cannot invoke a getter. */
export function safeStructuredOutput(output: unknown) {
  return (
    readEvidence(output, true).valid &&
    Buffer.byteLength(JSON.stringify(output)) <= 16_000
  );
}

/** Numeric leaves of a successful Native read, never coerced from text. */
export function evidenceValues(output: unknown): number[] {
  return readEvidence(output).values;
}

/** Only a complete, flat, one-dimensional record can be rendered as one
 * quantity. A label is copied verbatim, not used to infer a conversion. */
type Measure = { field: string; kind: "currency" | "unit"; unit: string };
const showsMeasure = (
  text: string,
  { measure: m, values }: Pick<Observation, "measure" | "values">,
) => !!m && text.includes(`${m.field}: ${values[0]} ${m.unit}`);
function measure(
  output: unknown,
  values: readonly number[],
): Measure | undefined {
  // Only reachable after readEvidence checked plain data descriptors.
  if (
    values.length !== 1 ||
    !output ||
    typeof output !== "object" ||
    Array.isArray(output)
  )
    return;
  const keys = Object.keys(output);
  if (keys.length !== 2) return;
  const kind = keys.find((key) => key === "currency" || key === "unit");
  const field = keys.find((key) => key !== kind);
  if (!kind || !field || !displayField.test(field)) return;
  const data = output as Record<string, unknown>;
  const unit = data[kind];
  if (data[field] !== values[0] || typeof unit !== "string") return;
  if (
    kind === "currency"
      ? !/^[A-Z]{3}$/.test(unit)
      : !/^[\p{L}°%]{1,12}$/u.test(unit)
  )
    return;
  return { field, kind, unit };
}

export function observation(
  tool: string,
  output: unknown,
):
  | (Omit<Observation, "origin" | "at"> & {
      date?: { field: string; value: string };
    })
  | undefined {
  if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(tool)) return;
  const { values, scalar, dates } = readEvidence(output);
  // Dates are for immediate display only, never ledger operands.
  if (!values.length)
    return dates.length === 1
      ? { tool, values, scalar, date: dates[0]! }
      : undefined;
  const quantity = measure(output, values);
  return { tool, values, scalar, ...(quantity ? { measure: quantity } : {}) };
}

type Observation = {
  /** Private source identity, never a selector or permission. */
  sourceRef?: string;
  origin: string;
  tool: string;
  at: number;
  values: number[];
  scalar: boolean;
  measure?: Measure;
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

function binding(run: Run, turn: Turn, reads?: readonly Observation[]) {
  const origin = turn.company;
  if (
    !run.visitor ||
    run.archived ||
    !(Date.now() < run.expires) ||
    turn.role !== "assistant" ||
    turn.direct ||
    turn.outcome ||
    turn.summary ||
    !turn.content ||
    turn.content.length > MAX_ANSWER ||
    !turn.accounts ||
    (origin
      ? !turn.accounts.includes(origin)
      : turn.accounts.length !== 2 ||
        new Set(turn.accounts).size !== 2 ||
        reads?.length !== 2 ||
        !reads.every(
          (r, i) => r.sourceRef && r.origin === turn.accounts![i],
        )) ||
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
        // Keep old flat evidence compatible. Bind structured sources to their
        // exact values as well as the displayed turn and current account.
        ...(reads?.some((read) => read.sourceRef !== undefined) ? [reads] : []),
      ]),
    )
    .digest("base64url");
}

/** Called only for actual selected read results immediately after recordTurn. */
export function rememberEvidence(
  run: Run,
  at: Connection,
  results: readonly { tool: string; output: unknown }[],
  sourceRef?: string,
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
  const displayed = displayedNumbers(turn.content);
  if (!displayed.size) return;
  const observedAt = Date.now();
  const reads: Observation[] = [];
  if (
    sourceRef !== undefined &&
    (results.length !== 1 || !validSourceRef(sourceRef))
  )
    return;
  for (const { tool, output } of results.slice(0, MAX_READS)) {
    const fact = observation(tool, output);
    if (!fact || (sourceRef && !fact.measure)) continue;
    const shown = fact.values.filter((value) => displayed.has(String(value)));
    if (fact.measure && !showsMeasure(turn.content, fact)) continue;
    if (shown.length)
      reads.push({
        ...fact,
        origin,
        at: observedAt,
        values: shown,
        ...(sourceRef ? { sourceRef } : {}),
      });
  }
  if (!reads.length) return;
  retain(run, turn, reads);
}

/** One combined answer depends on both grants; never attribute it to either alone. */
export function rememberPair(
  run: Run,
  completed: readonly {
    at: Connection;
    fact: NonNullable<ReturnType<typeof observation>>;
    sourceRef: string | undefined;
  }[],
) {
  const turn = run.history.at(-1);
  if (!turn || turn.company || completed.length !== 2) return;
  const reads: Observation[] = [];
  for (const { at, fact, sourceRef } of completed) {
    if (
      !sourceRef ||
      !run.connections.includes(at) ||
      fact.values.length !== 1 ||
      !showsMeasure(turn.content, fact)
    )
      return;
    reads.push({ ...fact, sourceRef, origin: originOf(at), at: Date.now() });
  }
  retain(run, turn, reads);
}

function retain(run: Run, turn: Turn, reads: Observation[]) {
  const key = binding(run, turn, reads);
  if (!key) return;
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
      !evidence.binding ||
      !Array.isArray(evidence.reads) ||
      evidence.reads.length > MAX_READS ||
      !evidence.reads.every(
        (r) =>
          r &&
          Array.isArray(r.values) &&
          r.values.length <= MAX_VALUES &&
          r.values.every(safeNumber) &&
          (r.sourceRef === undefined ||
            (validSourceRef(r.sourceRef) &&
              !!r.measure &&
              !r.scalar &&
              r.values.length === 1)),
      ) ||
      !current.delete(turn) ||
      binding(run, turn, evidence.reads) !== evidence.binding
    )
      continue;
    kept++;
    reads.unshift(
      ...evidence.reads.map((read) => ({
        ...read,
        values: [...read.values],
        ...(read.measure ? { measure: { ...read.measure } } : {}),
      })),
    );
  }
  return reads;
}
