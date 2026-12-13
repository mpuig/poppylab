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
  return readAccountReceipts(storage, key) ?? [];
}

function readAccountReceipts(
  storage: ReceiptStorage,
  key: string,
): ActionReceipt[] | null | undefined {
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return undefined;
  }
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed
          .filter(
            (r) => typeof r?.id === "string" && Number.isFinite(r.recordedAt),
          )
          .slice(0, RECEIPT_LIMIT)
      : [];
  } catch {
    return [];
  }
}

function unionReceipts(...lists: ActionReceipt[][]): ActionReceipt[] {
  const byId = new Map<string, ActionReceipt>();
  for (const list of lists) {
    for (const receipt of list) {
      if (!byId.has(receipt.id)) byId.set(receipt.id, receipt);
    }
  }
  return [...byId.values()].sort((a, b) => b.recordedAt - a.recordedAt);
}

function reuseReceipts(
  previous: ActionReceipt[],
  next: ActionReceipt[],
): ActionReceipt[] {
  return JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
}

export function recordAccountReceipts(
  storage: ReceiptStorage,
  key: string,
  previous: ActionReceipt[],
  conversation: ConversationState,
): ActionReceipt[] {
  const stored = readAccountReceipts(storage, key);
  // Trust the persisted copy of a known receipt, including its original time.
  const known = unionReceipts(stored ?? [], previous);
  const seen = new Set(known.map((receipt) => receipt.id));
  const added: ActionReceipt[] = [];
  for (const p of conversation.proposals) {
    if (p.state !== "succeeded") continue;
    const id = `${p.company.origin}::${p.id}::${p.revision}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const reference =
      p.approvedBy?.reference ??
      p.result?.match(/\b(NW[A-Z0-9]{4}|[A-Z]{2,4}-\d{3,})\b/)?.[1];
    added.unshift({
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
  const next = unionReceipts(added, known).slice(0, RECEIPT_LIMIT);
  // If storage could not be read, do not overwrite data we could not merge.
  if (
    stored !== undefined &&
    (next.length !== (stored?.length ?? 0) ||
      next.some((r, i) => r !== stored?.[i]))
  ) {
    try {
      storage.setItem(key, JSON.stringify(next));
    } catch {
      // Keep receipts available for the current session if storage is unavailable.
    }
  }
  return reuseReceipts(previous, next);
}

/** Lives only as long as the session that verified this account. */
export class AccountReceiptSession {
  private items: ActionReceipt[] = [];

  constructor(
    private readonly storage: ReceiptStorage,
    private readonly key: string,
    private readonly current: () => boolean,
    private readonly publish: (items: ActionReceipt[]) => void,
  ) {}

  refresh(changedKey: string | null): void {
    if ((changedKey !== null && changedKey !== this.key) || !this.current())
      return;
    // Storage events are wakeups, not snapshots. Never write from this path.
    const stored = readAccountReceipts(this.storage, this.key);
    if (stored === undefined) return;
    const next =
      stored === null
        ? []
        : unionReceipts(stored, this.items).slice(0, RECEIPT_LIMIT);
    this.update(reuseReceipts(this.items, next));
  }

  async record(conversation: ConversationState): Promise<void> {
    if (!conversation.proposals.some((p) => p.state === "succeeded")) return;
    let started = false;
    const write = () => {
      started = true;
      // Recheck after waiting, even for a new login using the same receipt key.
      if (this.current()) {
        this.update(
          recordAccountReceipts(
            this.storage,
            this.key,
            this.items,
            conversation,
          ),
        );
      }
    };
    try {
      const locks = globalThis.navigator?.locks;
      if (locks) {
        await locks.request(this.key, write);
        return;
      }
    } catch (error) {
      if (started) throw error;
      // A browser may expose Web Locks but deny access. Merge best-effort.
    }
    write();
  }

  private update(items: ActionReceipt[]): void {
    if (items === this.items) return;
    this.items = items;
    this.publish(items);
  }
}
