export const MAX_ACCOUNT_OPERATION_AUTHORITY = 512;

// prepareUntil exists ONLY before the atomic checkpoint. A legacy claim
// without it may already have been sent, even if no run survives.
export type Claim = { claim: string; manual: boolean; prepareUntil?: number };
export type Authority = Record<string, true | string[] | Claim | "done">;
export type Row = Authority | "saturated";

export function preparing(
  entry: Authority[string],
): entry is Claim & { prepareUntil: number } {
  return (
    !!entry &&
    typeof entry === "object" &&
    !Array.isArray(entry) &&
    typeof entry.claim === "string" &&
    /^[A-Za-z0-9_-]{43}$/.test(entry.claim) &&
    typeof entry.manual === "boolean" &&
    typeof entry.prepareUntil === "number" &&
    Number.isSafeInteger(entry.prepareUntil) &&
    entry.prepareUntil > 0 &&
    Object.keys(entry).length === 3
  );
}

/** Pure plan. Commit only against the exact row version that was inspected. */
export function reclaimPreparations(row: Authority, now: number) {
  let next: Authority | undefined;
  let recovered = 0;
  for (const [action, entry] of Object.entries(row)) {
    if (!preparing(entry) || entry.prepareUntil > now) continue;
    next ??= { ...row };
    if (entry.manual) next[action] = true;
    else delete next[action];
    recovered++;
  }
  return { next, recovered };
}
