export const MAX_ACCOUNT_OPERATION_AUTHORITY = 512;

// prepareUntil exists ONLY before the atomic checkpoint. A legacy claim
// without it may already have been sent, even if no run survives.
export type Claim = {
  claim: string;
  manual: boolean;
  prepareUntil?: number;
  linked?: true;
};
// Outside the digest alphabet. Never drop evidence to make room for a replacement.
// true stops automatic sends; "done" stops every first send. Retries remain available.
export const OVERFLOW = "!overflow";
export type Authority = Record<string, true | string[] | Claim | "done">;
export type Row = Authority | "saturated";

export const authoritySize = (row: Authority) =>
  Object.keys(row).length - Number(Object.hasOwn(row, OVERFLOW));

export function ownerClaim(
  entry: Authority[string] | undefined,
): entry is Claim & { prepareUntil?: never; linked?: never } {
  return (
    !!entry &&
    typeof entry === "object" &&
    !Array.isArray(entry) &&
    typeof entry.claim === "string" &&
    /^[A-Za-z0-9_-]{43}$/.test(entry.claim) &&
    typeof entry.manual === "boolean" &&
    Object.keys(entry).length === 2
  );
}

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

export type Resolution = {
  key: string;
  action: string;
  claim: string;
  outcome: "performed" | "close" | "release";
};

/** Only the owner can retire its fence and the IDs returned on its retries. */
export function resolveClaim(
  row: Authority,
  { action, claim, outcome }: Resolution,
) {
  const owner = row[action];
  if (
    (!ownerClaim(owner) && !(owner && preparing(owner))) ||
    owner.claim !== claim
  )
    return;
  const next = { ...row };
  for (const [id, entry] of Object.entries(row)) {
    if (
      !entry ||
      typeof entry !== "object" ||
      Array.isArray(entry) ||
      entry.claim !== claim ||
      (id !== action && !entry.linked)
    )
      continue;
    if (outcome === "performed") next[id] = "done";
    else if (owner.manual || entry.manual || outcome === "close")
      next[id] = true;
    else delete next[id];
  }
  return next;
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
