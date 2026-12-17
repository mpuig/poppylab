import { isDeepStrictEqual } from "node:util";
import { connectionAt } from "./connections";
import { approvalReference } from "./operation-policy";
import { storedOperation } from "./operation-store";
import type { Run } from "./run-types";
import type { Held } from "./runs";

/** Reconciliation only, never a quota refund. A late Company receipt may
 * strengthen a settled fence. Releasing one requires the original owner. */
export function mergedAuthority(
  held: Held,
  stored: Run,
  winnerRun: Run,
  owns: boolean,
) {
  return (held.approvalRefunds ?? []).filter(
    ({ origin, operationId, resolution }) => {
      if (!resolution) return false;
      const at = (r: Run) => {
        const c = connectionAt(r, origin);
        return c && storedOperation(c, operationId);
      };
      const winner = at(winnerRun),
        prior = at(stored);
      if (
        !winner ||
        winner.state === "uncertain" ||
        !isDeepStrictEqual(winner, at(held.run))
      )
        return false;
      if (
        resolution.outcome === "performed" &&
        winner.state === "succeeded" &&
        !winner.userSaid &&
        winner.authorityClaim === resolution.claim
      )
        return true;
      if (
        !owns ||
        prior?.state !== "uncertain" ||
        prior.authorityClaim !== resolution.claim ||
        prior.revision !== winner.revision
      )
        return false;
      if (!winner.userSaid) return resolution.outcome === "close";
      if (
        winner.authorityClaim !== resolution.claim ||
        !prior.approval?.reference ||
        prior.approval.reference !== approvalReference(winner)
      )
        return false;
      return winner.userSaid.outcome === "not_done"
        ? winner.state === "expired" && resolution.outcome !== "performed"
        : winner.state === "succeeded" && resolution.outcome === "performed";
    },
  );
}
