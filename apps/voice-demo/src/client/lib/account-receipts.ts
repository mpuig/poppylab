import type { ActionReceipt, ConversationState } from "../../shared/types.ts";

type ReceiptStorage = Pick<Storage, "getItem" | "setItem">;

const RECEIPT_LIMIT = 40;

export function accountReceiptKey(target: string, accountId: string): string {
  return `poppy_voice_receipts_v2:${JSON.stringify([new URL(target).origin, accountId])}`;
}

export function loadAccountReceipts(
  storage: ReceiptStorage,
  key: string,
): ActionReceipt[] {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(key) ?? "[]");
    return Array.isArray(parsed) ? parsed.slice(0, RECEIPT_LIMIT) : [];
  } catch {
    return [];
  }
}

export function recordAccountReceipts(
  storage: ReceiptStorage,
  key: string,
  previous: ActionReceipt[],
  conversation: ConversationState,
): ActionReceipt[] {
  const next = [...previous];
  for (const p of conversation.proposals) {
    if (p.state !== "succeeded") continue;
    const id = `${p.company.origin}::${p.id}::${p.revision}`;
    if (next.some((r) => r.id === id)) continue;
    const reference =
      p.approvedBy?.reference ??
      p.result?.match(/\b(NW[A-Z0-9]{4}|[A-Z]{2,4}-\d{3,})\b/)?.[1];
    next.unshift({
      id,
      conversationId: conversation.id,
      company: p.company,
      proposalId: p.id,
      revision: p.revision,
      summary: p.summary ?? p.spoken,
      spoken: p.spoken,
      ...(p.result ? { result: p.result } : {}),
      ...(reference ? { reference } : {}),
      ...(p.approvedBy?.approver ? { approver: p.approvedBy.approver } : {}),
      terms: p.terms,
      recordedAt: Date.now(),
    });
  }
  if (next.length === previous.length) return previous;
  const bounded = next.slice(0, RECEIPT_LIMIT);
  try {
    storage.setItem(key, JSON.stringify(bounded));
  } catch {
    // Keep receipts available for the current session if storage is unavailable.
  }
  return bounded;
}
