import type { Run } from "./run-types";

/** A unique place, shared by the reservation and that attempt's transfer records. */
export type RunPlace = {
  id: string;
  ticket: string;
  until: number;
  active: boolean;
};

/** Not a Run: ordinary readers and stale holders cannot use or save this row. */
export type RunTransfer =
  | {
      handoff: "outgoing";
      peer: string;
      place: RunPlace;
      run: Run;
      targetEpoch: string | null;
    }
  | { handoff: "incoming"; peer: string; place: RunPlace; run: Run }
  | { handoff: "retired"; peer: string; place: RunPlace; archive: boolean };

export function readRunTransfer(value: unknown): RunTransfer | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as RunTransfer;
  if (
    row.handoff === "outgoing" ||
    row.handoff === "incoming" ||
    row.handoff === "retired"
  )
    return row;
}
