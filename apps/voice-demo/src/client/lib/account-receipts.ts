import type { ActionReceipt, ConversationState } from "../../shared/types.ts";

type ReceiptStorage = Pick<Storage, "getItem" | "setItem">;

const RECEIPT_LIMIT = 40;

export function accountReceiptKey(target: string, accountId: string): string {
  return `poppy_voice_receipts_v2:${JSON.stringify([new URL(target).origin, accountId])}`;
}

type ReceiptCorrection = { id: string; changedAt: number; withdrawn: true };
type ReceiptEntry = ActionReceipt | ReceiptCorrection;
const isReceipt = (entry: ReceiptEntry): entry is ActionReceipt =>
  !("withdrawn" in entry);

function serverTime(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(new Date(value).getTime())
    ? value
    : undefined;
}

function version(entry: ReceiptEntry): number {
  return (
    serverTime(entry.changedAt) ??
    (isReceipt(entry) ? serverTime(entry.userSaid?.at) : undefined) ??
    -Infinity
  );
}

export function loadAccountReceipts(
  storage: ReceiptStorage,
  key: string,
): ActionReceipt[] {
  return (readReceiptEntries(storage, key) ?? []).filter(isReceipt);
}

function readReceiptEntries(
  storage: ReceiptStorage,
  key: string,
): ReceiptEntry[] | null | undefined {
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return undefined;
  }
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const entries: ReceiptEntry[] = [];
    for (const entry of parsed) {
      if (typeof entry?.id !== "string") continue;
      if (entry.withdrawn === true) {
        const changedAt = serverTime(entry.changedAt);
        if (changedAt !== undefined)
          entries.push({ id: entry.id, changedAt, withdrawn: true });
      } else if (Number.isFinite(entry.recordedAt)) entries.push(entry);
    }
    return retainEntries(mergeEntries(entries));
  } catch {
    return [];
  }
}

function mergeEntries(...lists: ReceiptEntry[][]): Map<string, ReceiptEntry> {
  const byId = new Map<string, ReceiptEntry>();
  for (const list of lists) {
    for (const entry of list) {
      const known = byId.get(entry.id);
      if (
        !known ||
        version(entry) > version(known) ||
        // The server can reuse the send time for the outcome. At that
        // version a success can advance an earlier non-success, not vice versa.
        (version(entry) === version(known) &&
          isReceipt(entry) &&
          (!isReceipt(known) || (entry.userSaid && !known.userSaid)))
      ) {
        byId.set(
          entry.id,
          known && isReceipt(known) && isReceipt(entry)
            ? { ...entry, recordedAt: known.recordedAt }
            : entry,
        );
      }
    }
  }
  return byId;
}

function retainEntries(entries: Map<string, ReceiptEntry>): ReceiptEntry[] {
  const all = [...entries.values()];
  const retentionTime = (entry: ReceiptEntry) =>
    version(entry) === -Infinity && isReceipt(entry)
      ? entry.recordedAt
      : version(entry);
  return [
    ...all
      .filter(isReceipt)
      .sort((a, b) => retentionTime(b) - retentionTime(a))
      .slice(0, RECEIPT_LIMIT),
    // Corrections retain no terms and have a separate bound so they don't
    // consume space reserved for visible receipts.
    ...all
      .filter((entry): entry is ReceiptCorrection => !isReceipt(entry))
      .sort((a, b) => b.changedAt - a.changedAt)
      .slice(0, RECEIPT_LIMIT),
  ];
}

function reuseReceipts(
  previous: ActionReceipt[],
  next: ActionReceipt[],
): ActionReceipt[] {
  return JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
}

function updateReceiptEntries(
  storage: ReceiptStorage,
  key: string,
  previous: ReceiptEntry[],
  conversation: ConversationState,
): ReceiptEntry[] {
  const stored = readReceiptEntries(storage, key);
  const incoming: ReceiptEntry[] = [];
  for (const p of conversation.proposals) {
    if (p.informational) continue;
    const id = `${p.company.origin}::${p.id}::${p.revision}`;
    const changedAt = serverTime(p.changedAt) ?? serverTime(p.userSaid?.at);
    if (p.state !== "succeeded" || p.userSaid?.outcome === "not_done") {
      if (changedAt !== undefined)
        incoming.push({ id, changedAt, withdrawn: true });
      continue;
    }
    const reference = p.userSaid
      ? undefined
      : (p.approvedBy?.reference ??
        p.result?.match(/\b(NW[A-Z0-9]{4}|[A-Z]{2,4}-\d{3,})\b/)?.[1]);
    incoming.unshift({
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
      ...(p.userSaid ? { userSaid: p.userSaid } : {}),
      terms: p.terms,
      ...(changedAt !== undefined ? { changedAt } : {}),
      recordedAt: Date.now(),
    });
  }
  const known = mergeEntries(stored ?? [], previous);
  const added = incoming.filter((entry) => !known.has(entry.id));
  const next = retainEntries(
    mergeEntries(added, [...known.values()], incoming),
  );
  // If storage could not be read, do not overwrite data we could not merge.
  if (
    stored !== undefined &&
    JSON.stringify(next) !== JSON.stringify(stored ?? [])
  ) {
    try {
      storage.setItem(key, JSON.stringify(next));
    } catch {
      // Keep receipts available for the current session if storage is unavailable.
    }
  }
  return next;
}

export function recordAccountReceipts(
  storage: ReceiptStorage,
  key: string,
  previous: ActionReceipt[],
  conversation: ConversationState,
): ActionReceipt[] {
  return reuseReceipts(
    previous,
    updateReceiptEntries(storage, key, previous, conversation).filter(
      isReceipt,
    ),
  );
}

/** Lives only as long as the session that verified this account. */
export class AccountReceiptSession {
  private entries: ReceiptEntry[] = [];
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
    const stored = readReceiptEntries(this.storage, this.key);
    if (stored === undefined) return;
    const next =
      stored === null ? [] : retainEntries(mergeEntries(stored, this.entries));
    this.update(next);
  }

  async record(conversation: ConversationState): Promise<void> {
    if (
      !conversation.proposals.some(
        (p) =>
          !p.informational &&
          (p.state === "succeeded" ||
            serverTime(p.changedAt) !== undefined ||
            serverTime(p.userSaid?.at) !== undefined),
      )
    )
      return;
    let started = false;
    const write = () => {
      started = true;
      // Recheck after waiting, even for a new login using the same receipt key.
      if (this.current()) {
        this.update(
          updateReceiptEntries(
            this.storage,
            this.key,
            this.entries,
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

  private update(entries: ReceiptEntry[]): void {
    this.entries = entries;
    const items = reuseReceipts(this.items, entries.filter(isReceipt));
    if (items === this.items) return;
    this.items = items;
    this.publish(items);
  }
}
