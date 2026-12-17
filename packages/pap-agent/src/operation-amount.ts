/**
 * The fields that can hold the amount an approval is about, most specific
 * first. `amount_due_cents` is what this approval charges, even beside a
 * total. `amount_cents` is what a payment or a transfer moves. The totals
 * are what an order comes to. A refund comes last: it leads only where
 * nothing is paid. No other field is ever the amount: a balance says what
 * an account holds, a "before" value what was already so, and a fee or a
 * difference is part of the price.
 */
const AMOUNT_KEYS = [
  "amount_due_cents",
  "amount_cents",
  "new_total_cents",
  "total_cents",
  "refund_cents",
] as const;

/** The first positive amount in field order, or the first zero if none. */
export function principalAmount(
  terms: Record<string, unknown>,
): { key: (typeof AMOUNT_KEYS)[number]; cents: number } | null {
  let zero: { key: (typeof AMOUNT_KEYS)[number]; cents: number } | null = null;
  for (const key of AMOUNT_KEYS) {
    const cents = terms[key];
    if (typeof cents !== "number" || !Number.isFinite(cents) || cents < 0)
      continue;
    if (cents !== 0) return { key, cents };
    zero ??= { key, cents };
  }
  return zero;
}

const BEFORE = /_before(?=_|$)/,
  AFTER = /_after(?=_|$)/;
/** The two fields of a change, when a field's name says it is one of them. */
export function sides(key: string) {
  if (key === "from" || key === "to")
    return { name: "", from: "from", to: "to" };
  if (key.startsWith("from_"))
    return { name: key.slice(5), from: key, to: `to_${key.slice(5)}` };
  if (key.startsWith("to_"))
    return { name: key.slice(3), from: `from_${key.slice(3)}`, to: key };
  if (BEFORE.test(key))
    return {
      name: key.replace(BEFORE, ""),
      from: key,
      to: key.replace(BEFORE, "_after"),
    };
  if (AFTER.test(key))
    return {
      name: key.replace(AFTER, ""),
      from: key.replace(AFTER, "_before"),
      to: key,
    };
  return undefined;
}

/** Existing conservative summary veto. A matching summary never grants authority. */
export function unmatchedAmounts(op: {
  terms?: Record<string, unknown>;
  summary?: string;
}) {
  const cents = Object.entries(op.terms ?? {}).flatMap(([key, value]) =>
    key.endsWith("_cents") && typeof value === "number" ? [value] : [],
  );
  if (!op.summary || !cents.length) return [];
  const named = [
    ...op.summary.matchAll(/[$€£]\s?(\d{1,3}(?:,\d{3})*|\d+)(?:\.(\d{1,2}))?/g),
  ].map((m) =>
    Math.round(
      Number(
        `${(m[1] ?? "0").replaceAll(",", "")}.${(m[2] ?? "0").padEnd(2, "0")}`,
      ) * 100,
    ),
  );
  return named.filter((amount) => !cents.includes(amount));
}
