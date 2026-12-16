import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fsyncSync,
  mkdirSync,
  openSync,
  writeSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isProxy } from "node:util/types";

const MAX_ATTEMPTS_PER_TURN = 3;
const MAX_ATTEMPTS = 432;
const MAX_REQUEST_BYTES = 48_000;
const MAX_OUTPUT_TOKENS = 512;

// Tokens × microdollars per million tokens = picodollars, with no rounding.
const MAX_COST_PICO_USD = 15_000_000_000_000n;

function dataRecord(value, keys) {
  if (!value || typeof value !== "object" || isProxy(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return null;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(descriptors).length !== keys.length) return null;
  const data = Object.create(null);
  for (const key of keys) {
    if (
      !Object.hasOwn(descriptors, key) ||
      !Object.hasOwn(descriptors[key], "value")
    )
      return null;
    data[key] = descriptors[key].value;
  }
  return data;
}

const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const digest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

function syncDirectory(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function writeRecord(path, flags, record) {
  const line = Buffer.from(`${JSON.stringify(record)}\n`);
  const fd = openSync(
    path,
    flags | constants.O_WRONLY | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    if (writeSync(fd, line) !== line.length) throw Error("short journal write");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

// Responses may include an explicit cache-write breakdown even when no
// writes were billed. The three-rate budget cannot price nonzero writes.
function cachedTokens(raw) {
  const legacy = dataRecord(raw, ["cached_tokens"]);
  if (legacy) return legacy.cached_tokens;
  const details = dataRecord(raw, [
    "cached_tokens",
    "cache_write_tokens",
    "cache_write_tokens_details",
  ]);
  if (details?.cache_write_tokens !== 0) return null;
  const writes = dataRecord(details.cache_write_tokens_details, [
    "ttl_12h_tokens",
    "ttl_30m_tokens",
  ]);
  if (writes?.ttl_12h_tokens !== 0 || writes.ttl_30m_tokens !== 0) return null;
  return details.cached_tokens;
}

function readUsage(raw, maxInputTokens) {
  const usage = dataRecord(raw, [
    "input_tokens",
    "input_tokens_details",
    "output_tokens",
    "output_tokens_details",
    "total_tokens",
  ]);
  if (!usage) return null;
  const input = usage.input_tokens;
  const cached = cachedTokens(usage.input_tokens_details);
  const output = usage.output_tokens;
  const reasoning = dataRecord(usage.output_tokens_details, [
    "reasoning_tokens",
  ])?.reasoning_tokens;
  const total = usage.total_tokens;
  if (
    ![input, cached, output, reasoning, total].every(isCount) ||
    input > maxInputTokens ||
    output > MAX_OUTPUT_TOKENS ||
    cached > input ||
    reasoning > output ||
    total !== input + output
  )
    return null;
  return { input, cached, output, reasoning };
}

/**
 * Offline accounting only; a ticket is not authorization. A separately frozen
 * adapter must measure the complete serialized UTF-8 body, pin the supplied
 * model and prices, and set max_output_tokens to ticket.maxOutputTokens (512,
 * including reasoning). One ticket covers one call, including failed calls.
 *
 * Reserve the entire documented context window as uncached input, plus
 * the output cap. Never estimate tokenizer overhead from bytes. Pin the
 * highest applicable rates, including long-context tiers. This does not
 * cover provider-stored context, attachments, server-side tools, or other
 * expansion or billing. Without those verified bounds, do not dispatch.
 * Only settle with complete authoritative usage for an unambiguous outcome;
 * pass missing usage for an ambiguous outcome (halts and retains the hold).
 *
 * Use a fresh path in a trusted existing parent on a local filesystem with
 * durable file and directory fsync. Never remove/reuse the run directory to
 * continue a run; there is no recovery or restart API, even after a crash.
 */
export function createBudget({ directory, model, prices, contextWindow }) {
  if (
    !Number.isSafeInteger(contextWindow) ||
    contextWindow <= MAX_OUTPUT_TOKENS
  )
    throw Error("unknown context window");
  const rates = dataRecord(prices, ["input", "cached", "output"]);
  if (
    !rates ||
    !Object.values(rates).every(isCount) ||
    rates.cached > rates.input
  )
    throw Error("unknown pricing");
  if (
    typeof model !== "string" ||
    !model.trim() ||
    typeof directory !== "string" ||
    !directory
  )
    throw Error("invalid budget configuration");

  const dir = resolve(directory);
  const journal = join(dir, "budget.ndjson");
  try {
    mkdirSync(dir, { mode: 0o700 });
    writeRecord(journal, constants.O_CREAT | constants.O_EXCL, {
      event: "start",
      version: 1,
      modelDigest: digest(model),
      contextWindow,
      prices: rates,
    });
    syncDirectory(dir);
    syncDirectory(dirname(dir));
  } catch {
    throw Error("cannot create fresh durable budget journal");
  }

  const cost = (input, cached, output) =>
    BigInt(input - cached) * BigInt(rates.input) +
    BigInt(cached) * BigInt(rates.cached) +
    BigInt(output) * BigInt(rates.output);
  const turnAttempts = new Map();
  const tokens = { input: 0, cached: 0, output: 0, reasoning: 0 };
  let attempts = 0;
  let settled = 0;
  let spent = 0n;
  let pending = null;
  let stopped = null;

  function append(record) {
    try {
      writeRecord(journal, constants.O_APPEND, record);
    } catch {
      stopped = "journal failure";
      throw Error(stopped);
    }
  }

  function stop(reason) {
    stopped = reason;
    append({ event: "stop", reason, attempts });
    throw Error(reason);
  }

  function reserve(meta, bytes) {
    if (stopped) throw Error(stopped);
    if (pending) stop("attempt already in flight");
    const turn = dataRecord(meta, ["arm", "stratum", "id", "turn"]);
    if (
      !turn ||
      !["current", "native"].includes(turn.arm) ||
      !["selected", "unselected"].includes(turn.stratum) ||
      typeof turn.id !== "string" ||
      !turn.id.length ||
      !isCount(turn.turn) ||
      turn.turn === 0
    )
      stop("invalid turn metadata");
    if (!isCount(bytes) || bytes === 0 || bytes > MAX_REQUEST_BYTES)
      stop("request byte limit");
    const idDigest = digest(turn.id);
    const key = `${turn.arm}:${turn.stratum}:${idDigest}:${turn.turn}`;
    const turnAttempt = (turnAttempts.get(key) ?? 0) + 1;
    if (turnAttempt > MAX_ATTEMPTS_PER_TURN) stop("turn attempt limit");
    if (attempts >= MAX_ATTEMPTS) stop("overall attempt limit");
    const maxInputTokens = contextWindow;
    const held = cost(maxInputTokens, 0, MAX_OUTPUT_TOKENS);
    if (spent + held > MAX_COST_PICO_USD) stop("spending limit");

    const attempt = attempts + 1;
    const ticket = Object.freeze({ maxOutputTokens: MAX_OUTPUT_TOKENS });
    append({
      event: "reserve",
      attempt,
      turnAttempt,
      arm: turn.arm,
      stratum: turn.stratum,
      idDigest,
      turn: turn.turn,
      bytes,
      maxInputTokens,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      heldPicoUsd: Number(held),
    });
    turnAttempts.set(key, turnAttempt);
    attempts = attempt;
    pending = { ticket, held, maxInputTokens };
    return ticket;
  }

  function settle(ticket, usage) {
    if (stopped) throw Error(stopped);
    if (!pending || pending.ticket !== ticket) stop("invalid ticket");
    const used = readUsage(usage, pending.maxInputTokens);
    if (!used) stop("unknown or out-of-bounds usage");
    const actual = cost(used.input, used.cached, used.output);
    append({
      event: "settle",
      attempt: attempts,
      tokens: used,
      costPicoUsd: Number(actual),
    });
    spent += actual;
    for (const key of Object.keys(tokens)) tokens[key] += used[key];
    settled++;
    pending = null;
  }

  function summary() {
    return {
      attempts,
      settled,
      tokens: { ...tokens },
      spentPicoUsd: Number(spent),
      heldPicoUsd: Number(pending?.held ?? 0n),
      stopped,
    };
  }

  // Cancellation is not proof of non-dispatch. Persist the stop without
  // releasing the worst-case hold or accepting a late settlement.
  function unconfirmed() {
    if (!stopped && pending) stop("unconfirmed provider outcome");
  }

  return { reserve, settle, summary, unconfirmed };
}
