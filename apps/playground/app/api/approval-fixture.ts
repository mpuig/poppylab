import { parseApprovalHeader } from "@poppy-lab/pap-client/core";

/** HTTP receipt for the approval actually delivered to the test Company. */
export function receiptFor(init?: RequestInit) {
  const approval = parseApprovalHeader(
    new Headers(init?.headers).get("Poppy-Approval"),
  );
  if (!approval) throw new Error("Expected an approval");
  const { revision, reference, approver } = approval;
  return { revision, reference, approver };
}
