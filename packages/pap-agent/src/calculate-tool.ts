/**
 * Arithmetic on amounts, exact: a model that subtracts in its head is
 * right most of the time, and money can't rest on most of the time. The
 * model gives an expression; the agent works it out with whole numbers
 * (a fraction of two `bigint`s, never a float), so 0.1 + 0.2 is 0.3 and
 * 12345.00 − 183.78 is 12161.22.
 *
 * - + − × ÷ and parentheses, on decimal numbers written with digits and a
 *   dot. A thousands separator is refused, not guessed: "12,345" is twelve
 *   thousand in one language and twelve in another.
 * - Bounded: the expression's length, each number's digits, the tokens,
 *   the nesting and the size of every value along the way.
 * - A result that is exact is given exactly. One that isn't (a division
 *   that doesn't come out, or more decimals than asked for) is rounded
 *   half away from zero, to the decimals asked for or the currency's, and
 *   the result says so.
 *
 * Pure: no I/O, and nothing of a Company's. What it returns is the agent's
 * own working, never Company content.
 */
import type { ApiTool } from "@poppy-lab/pap-client";

export const CALCULATE_LIMITS = {
  /** Characters of the expression. */
  expression: 200,
  /** Digits of one number. */
  digits: 30,
  /** Numbers, operators and parentheses. */
  tokens: 100,
  /** Parentheses and signs inside one another. */
  depth: 20,
  /** Digits of a value's numerator or denominator along the way. */
  size: 120,
  /** Decimals a result is given to, at most. */
  decimals: 12,
} as const;

/** A value as a fraction in lowest terms, its denominator positive. */
type Value = { n: bigint; d: bigint };

class CalcError extends Error {
  constructor(
    readonly reason:
      | "invalid_expression"
      | "division_by_zero"
      | "too_large"
      | "invalid_option",
    message: string,
  ) {
    super(message);
  }
}

const abs = (x: bigint) => (x < 0n ? -x : x);
const gcd = (a: bigint, b: bigint): bigint => {
  a = abs(a);
  b = abs(b);
  while (b) [a, b] = [b, a % b];
  return a;
};

function value(n: bigint, d: bigint): Value {
  if (d === 0n) throw new CalcError("division_by_zero", "It divides by zero.");
  if (d < 0n) [n, d] = [-n, -d];
  const g = gcd(n, d) || 1n;
  const v = { n: n / g, d: d / g };
  if (
    abs(v.n).toString().length > CALCULATE_LIMITS.size ||
    v.d.toString().length > CALCULATE_LIMITS.size
  )
    throw new CalcError("too_large", "A value grew too large to work with.");
  return v;
}

/** The expression's tokens: numbers, operators and parentheses. */
function tokens(expression: string) {
  const text = expression
    .replace(/[−–]/g, "-")
    .replace(/×/g, "*")
    .replace(/÷/g, "/");
  const found: string[] = [];
  const TOKEN = /\s*(?:(\d+(?:\.\d+)?|\.\d+)|([-+*/()]))/y;
  let at = 0;
  while (at < text.length) {
    if (!text.slice(at).trim()) break;
    TOKEN.lastIndex = at;
    const match = TOKEN.exec(text);
    if (!match)
      throw new CalcError(
        "invalid_expression",
        "Use numbers written with digits and a dot for decimals (no thousands separators, units or currency signs), + - * / and parentheses.",
      );
    const token = match[1] ?? match[2]!;
    if (match[1] && match[1].replace(".", "").length > CALCULATE_LIMITS.digits)
      throw new CalcError("too_large", "A number has too many digits.");
    found.push(token);
    if (found.length > CALCULATE_LIMITS.tokens)
      throw new CalcError("too_large", "The expression is too long.");
    at = TOKEN.lastIndex;
  }
  if (!found.length)
    throw new CalcError("invalid_expression", "The expression is empty.");
  return found;
}

/** A decimal number as written, exactly. */
function decimal(text: string): Value {
  const [whole = "", fraction = ""] = text.split(".");
  return value(
    BigInt(`${whole || "0"}${fraction}`),
    10n ** BigInt(fraction.length),
  );
}

/** The expression's value: the usual precedence, left to right. */
function evaluate(expression: string): Value {
  const list = tokens(expression);
  let i = 0;
  const peek = () => list[i];
  const expect = (token: string) => {
    if (list[i] !== token)
      throw new CalcError(
        "invalid_expression",
        `Expected "${token}" in the expression.`,
      );
    i++;
  };
  const sum = (depth: number): Value => {
    let left = product(depth);
    while (peek() === "+" || peek() === "-") {
      const op = list[i++];
      const right = product(depth);
      left =
        op === "+"
          ? value(left.n * right.d + right.n * left.d, left.d * right.d)
          : value(left.n * right.d - right.n * left.d, left.d * right.d);
    }
    return left;
  };
  const product = (depth: number): Value => {
    let left = unary(depth);
    while (peek() === "*" || peek() === "/") {
      const op = list[i++];
      const right = unary(depth);
      left =
        op === "*"
          ? value(left.n * right.n, left.d * right.d)
          : value(left.n * right.d, left.d * right.n);
    }
    return left;
  };
  const unary = (depth: number): Value => {
    if (depth > CALCULATE_LIMITS.depth)
      throw new CalcError("too_large", "The expression nests too deeply.");
    if (peek() === "-") {
      i++;
      const v = unary(depth + 1);
      return { n: -v.n, d: v.d };
    }
    if (peek() === "+") {
      i++;
      return unary(depth + 1);
    }
    if (peek() === "(") {
      i++;
      const v = sum(depth + 1);
      expect(")");
      return v;
    }
    const token = list[i++];
    if (token === undefined || !/^[\d.]/.test(token))
      throw new CalcError(
        "invalid_expression",
        "A number is missing in the expression.",
      );
    return decimal(token);
  };
  const result = sum(0);
  if (i < list.length)
    throw new CalcError(
      "invalid_expression",
      `Unexpected "${list[i]}" in the expression.`,
    );
  return result;
}

/** How many decimals a value has written exactly, or none: it never ends. */
function exactDecimals(v: Value): number | undefined {
  let d = v.d;
  let twos = 0;
  let fives = 0;
  while (d % 2n === 0n) {
    d /= 2n;
    twos++;
  }
  while (d % 5n === 0n) {
    d /= 5n;
    fives++;
  }
  return d === 1n ? Math.max(twos, fives) : undefined;
}

/** `v` to `places` decimals, half away from zero, as digits and a dot. */
function written(v: Value, places: number) {
  const scale = 10n ** BigInt(places);
  const scaled = abs(v.n) * scale;
  let units = scaled / v.d;
  if ((scaled % v.d) * 2n >= v.d) units++;
  const digits = units.toString().padStart(places + 1, "0");
  const whole = digits.slice(0, digits.length - places);
  const fraction = places ? `.${digits.slice(-places)}` : "";
  return `${v.n < 0n && units !== 0n ? "-" : ""}${whole}${fraction}`;
}

/** The decimals of a currency's minor unit: 2 for USD, 0 for JPY. */
function currencyDecimals(currency: string) {
  if (!/^[A-Z]{3}$/.test(currency))
    throw new CalcError(
      "invalid_option",
      "currency is a three-letter ISO 4217 code, such as USD.",
    );
  try {
    return (
      new Intl.NumberFormat("en", {
        style: "currency",
        currency,
      }).resolvedOptions().maximumFractionDigits ?? 2
    );
  } catch {
    throw new CalcError("invalid_option", "That currency isn't known.");
  }
}

export type Calculated =
  | {
      result: string;
      exact: true;
      currency?: string;
    }
  | {
      result: string;
      exact: false;
      rounded: string;
      currency?: string;
    }
  | { error: CalcError["reason"]; note: string };

/**
 * The expression worked out exactly, given to `decimals` places, or the
 * currency's, when either is given; otherwise as many as it has.
 */
export function calculate(
  expression: unknown,
  options: { decimals?: unknown; currency?: unknown } = {},
): Calculated {
  try {
    if (
      typeof expression !== "string" ||
      expression.length > CALCULATE_LIMITS.expression
    )
      throw new CalcError(
        "invalid_expression",
        `Give the expression as text, at most ${CALCULATE_LIMITS.expression} characters.`,
      );
    const { decimals, currency } = options;
    if (
      decimals !== undefined &&
      (!Number.isInteger(decimals) ||
        (decimals as number) < 0 ||
        (decimals as number) > CALCULATE_LIMITS.decimals)
    )
      throw new CalcError(
        "invalid_option",
        `decimals is a whole number from 0 to ${CALCULATE_LIMITS.decimals}.`,
      );
    if (currency !== undefined && typeof currency !== "string")
      throw new CalcError("invalid_option", "currency is a text code.");
    const places =
      (decimals as number | undefined) ??
      (currency !== undefined ? currencyDecimals(currency) : undefined);
    const v = evaluate(expression);
    const has = exactDecimals(v);
    const at = places ?? Math.min(has ?? Infinity, CALCULATE_LIMITS.decimals);
    const result = written(v, at);
    const unit = currency !== undefined ? { currency } : {};
    // Exact when no decimal it has is lost: a currency's places are
    // filled with zeros, never rounded away.
    return has !== undefined && has <= at
      ? { result, exact: true, ...unit }
      : {
          result,
          exact: false,
          rounded: `half away from zero, to ${at} decimal place${at === 1 ? "" : "s"}`,
          ...unit,
        };
  } catch (error) {
    if (error instanceof CalcError)
      return { error: error.reason, note: error.message };
    throw error;
  }
}

/** The tool a model turn is offered, at every Company: the agent's own. */
export function calculateTool(): ApiTool {
  return {
    description:
      "Exact arithmetic on amounts: + - * / and parentheses, on numbers written with digits and a dot for decimals (no thousands separators, units or currency signs), as in 12345.00 - (99.95 + 83.83). Give currency (an ISO code) or decimals to have the result to that many places. A result that isn't exact is rounded half away from zero, and says so. The agent's own working, not a Company's.",
    schema: {
      type: "object",
      properties: {
        expression: {
          type: "string",
          maxLength: CALCULATE_LIMITS.expression,
        },
        currency: { type: "string", pattern: "^[A-Z]{3}$" },
        decimals: {
          type: "integer",
          minimum: 0,
          maximum: CALCULATE_LIMITS.decimals,
        },
      },
      required: ["expression"],
      additionalProperties: false,
    },
    execute: async (input) => {
      const { expression, currency, decimals } = (input ?? {}) as Record<
        string,
        unknown
      >;
      return calculate(expression, { currency, decimals });
    },
  };
}
