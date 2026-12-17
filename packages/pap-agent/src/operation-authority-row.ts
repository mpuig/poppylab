export const OPERATION_AUTHORITY_PREFIX = "operation-authority:";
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
  Object.keys(row).filter((id) => !id.startsWith("!")).length;

export const retryKey = (claim: string) => `!retry:${claim}`;
// The source may still learn a replacement after its conversation lease ends.
export const flightKey = (claim: string) => `!flight:${claim}`;
export const exitKey = (accountHash: string) => `!exit:${accountHash}`;
export function accountBlocked(
  row: Authority,
  hash: string,
  automatic: boolean,
) {
  const legacy = row[`!legacy:${hash}`];
  return (
    !!row[exitKey(hash)] ||
    legacy === "done" ||
    (automatic && !!legacy) ||
    Object.entries(row).some(
      ([id, value]) =>
        id.startsWith("!retry:") && Array.isArray(value) && value[0] === hash,
    )
  );
}

/** A late receipt can strengthen a released fence, never release a new owner. */
export function confirmActions(row: Authority, resolution: Resolution) {
  const next = { ...row };
  clearRetry(next, resolution);
  for (const id of [resolution.action, ...(resolution.linkedActions ?? [])]) {
    const entry = next[id];
    if (entry === "done") continue;
    if (
      (entry && entry !== true) ||
      (!entry && authoritySize(next) >= MAX_ACCOUNT_OPERATION_AUTHORITY)
    )
      next[OVERFLOW] = "done";
    else next[id] = "done";
  }
  return next;
}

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
  linkedActions?: string[];
  nonce?: string;
};

/** A settlement or older writer cannot acknowledge an in-flight Retry. */
function clearRetry(row: Authority, { claim, nonce }: Resolution) {
  for (const key of [retryKey(claim), flightKey(claim)]) {
    const marker = row[key];
    if (nonce && Array.isArray(marker) && marker[1] === nonce) delete row[key];
  }
}

/** Only the owner can retire its fence and the IDs returned on its retries. */
export function resolveClaim(row: Authority, resolution: Resolution) {
  const { action, claim, outcome } = resolution;
  const owner = row[action];
  if (
    (!ownerClaim(owner) && !(owner && preparing(owner))) ||
    owner.claim !== claim
  )
    return;
  const next = { ...row };
  clearRetry(next, resolution);
  for (const [id, entry] of Object.entries(row)) {
    if (
      !entry ||
      typeof entry !== "object" ||
      Array.isArray(entry) ||
      entry.claim !== claim ||
      (id !== action &&
        (entry.linked !== true ||
          typeof entry.manual !== "boolean" ||
          Object.keys(entry).length !== 3))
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
