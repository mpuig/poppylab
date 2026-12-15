import { isDeepStrictEqual } from "node:util";
import { originOf } from "./connections";
import { fingerprint } from "./operation-evidence";
import {
  authoritySize,
  exitKey,
  MAX_ACCOUNT_OPERATION_AUTHORITY,
  OPERATION_AUTHORITY_PREFIX,
  OVERFLOW,
  ownerClaim,
  preparing,
  type Authority,
  type Row,
} from "./operation-authority-row";
import type { Backend } from "./run-backend";
import type { Run } from "./run-types";
import { readRun } from "./run-record";

/** Only restrictive facts can be inferred at upgrade. A legacy Retry did not
 * record the replacement ID. Never guess one from a neighbouring proposal. */
export function legacyRestrictions(run: Run, retiring: boolean) {
  const result = new Map<string, Authority>();
  for (const c of run.connections) {
    const key = OPERATION_AUTHORITY_PREFIX + originOf(c);
    for (const op of Object.values(c.operations ?? {})) {
      if (!op.account || !op.authorityClaim || op.authorityV2) continue;
      const action = fingerprint(JSON.stringify([op.account, op.operation_id]));
      const row = result.get(key) ?? {};
      if (op.state === "uncertain") {
        if (!retiring) continue;
        row[`!legacy:${fingerprint(op.account)}`] = "done";
      } else if (op.state === "succeeded") row[action] = "done";
      else if (
        op.agentSuperseded ||
        op.agentDeclined ||
        op.requiresHumanApproval ||
        op.state === "refused"
      )
        row[action] = true;
      else continue;
      result.set(key, row);
    }
  }
  return result;
}

/** Join digest-only evidence. Never evict, downgrade, or silently adopt a
 * different pending owner. An imported preparation cannot expire locally:
 * only the source can know whether its checkpoint won. */
export function joinRestrictions(current: Row, incoming: Row): Row {
  if (current === "saturated") return current;
  if (incoming === "saturated") return { ...current, [OVERFLOW]: "done" };
  const next = { ...current };
  for (const [id, value] of Object.entries(incoming)) {
    if (id.startsWith("!exit:") || id.startsWith("!import:")) continue;
    const old = next[id];
    if (old === "done" || isDeepStrictEqual(old, value)) continue;
    if (
      !old &&
      !id.startsWith("!") &&
      authoritySize(next) >= MAX_ACCOUNT_OPERATION_AUTHORITY
    ) {
      if (next[OVERFLOW] !== "done")
        next[OVERFLOW] = value === true ? true : "done";
      continue;
    }
    if (!old)
      next[id] = preparing(value)
        ? { claim: value.claim, manual: value.manual }
        : value;
    else if (old === true)
      next[id] =
        typeof value === "object" && !Array.isArray(value)
          ? {
              claim: value.claim,
              manual: true,
              ...(value.linked && { linked: true }),
            }
          : value;
    else if (value === true && typeof old === "object" && !Array.isArray(old))
      next[id] = { ...old, manual: true };
    else next[OVERFLOW] = "done";
  }
  if (Object.keys(next).length > MAX_ACCOUNT_OPERATION_AUTHORITY * 3)
    throw Error("Authority metadata full");
  return next;
}

async function change(
  b: Backend,
  bucket: string,
  key: string,
  plan: (row: Row) => Row,
) {
  for (let n = 0; n < 5; n++) {
    const entry = await b.get(bucket, key);
    const row = (entry?.value ?? {}) as Row;
    const next = plan(row);
    if (
      isDeepStrictEqual(row, next) ||
      (await b.put(bucket, key, next, entry?.version ?? null))
    )
      return next;
  }
  throw Error("Authority handoff conflict");
}

export async function preserveAuthority(b: Backend, bucket: string, run: Run) {
  for (const [key, facts] of legacyRestrictions(run, true))
    await change(b, bucket, key, (row) => joinRestrictions(row, facts));
}

/** Called only with a retirement proof and an unpublished destination.
 * Fence the original account first, including partial moves. Repeated access
 * must not reinstall a claim the destination has already reconciled. */
export async function handoffAuthority(
  b: Backend,
  from: string,
  to: string,
  run: Run,
  locked: (run: Run) => boolean,
) {
  for (const c of run.connections) {
    const accounts = new Set([
      c.companyAccount,
      ...Object.values(c.operations ?? {}).map((op) => op.account),
    ]);
    const key = OPERATION_AUTHORITY_PREFIX + originOf(c);
    for (const account of accounts) {
      if (!account) continue;
      const hash = fingerprint(account),
        exit = exitKey(hash),
        target = fingerprint(to);
      const imported = `!import:${fingerprint(JSON.stringify([from, account]))}`;
      let source = await change(b, from, key, (row) => {
        if (row === "saturated") return row;
        const owner = row[exit];
        if (owner && (!Array.isArray(owner) || owner[0] !== target))
          throw Error("Account already transferred");
        if (
          !owner &&
          Object.keys(row).length >= MAX_ACCOUNT_OPERATION_AUTHORITY * 3
        )
          throw Error("Authority metadata full");
        return { ...row, [exit]: [target] };
      });
      // The exit fence stops new checkpoints, but a busy sibling may still
      // learn a replacement ID. Keep the incoming copy hidden until its
      // response is settled, then import the latest restrictions, not the
      // snapshot from before the scan. Never expire an approval by time.
      if (source !== "saturated" && Object.values(source).some(ownerClaim)) {
        let expired = false;
        for (const [, entry] of await b.list(from, "run:")) {
          const sibling = readRun(entry.value);
          if (!sibling?.busy) continue;
          const at = sibling.connections.find(
            (other) => originOf(other) === originOf(c),
          );
          if (
            !Object.values(at?.operations ?? {}).some(
              (op) =>
                op.account === account &&
                op.state === "uncertain" &&
                op.approval?.approver === "agent",
            )
          )
            continue;
          if (locked(sibling)) return false;
          expired = true;
        }
        const latest = (await b.get(from, key))?.value as Row | undefined;
        if (
          !latest ||
          (latest !== "saturated" && !isDeepStrictEqual(latest[exit], [target]))
        )
          throw Error("Authority exit lost");
        source = expired
          ? joinRestrictions(latest, { [`!legacy:${hash}`]: true })
          : latest;
      }
      const restrictions = source;
      await change(b, to, key, (row) => {
        if (row === "saturated" || row[imported]) return row;
        return joinRestrictions({ ...row, [imported]: true }, restrictions);
      });
    }
  }
  for (const [key, facts] of legacyRestrictions(run, false))
    await change(b, to, key, (row) => joinRestrictions(row, facts));
  return true;
}
