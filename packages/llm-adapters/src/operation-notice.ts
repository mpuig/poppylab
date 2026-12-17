export type OperationNotice = Readonly<{
  status: "approval_required" | "outcome_unknown";
  note: string;
}>;

const notices = new WeakMap<object, OperationNotice>();

/** Associate agent-recorded state with the returned object, not its JSON. */
export function withOperationNotice<T extends object>(
  result: T,
  notice: OperationNotice | undefined,
): T {
  if (notice) notices.set(result, notice);
  return result;
}

export function operationNotice(result: unknown): OperationNotice | undefined {
  return result !== null && typeof result === "object"
    ? notices.get(result)
    : undefined;
}
