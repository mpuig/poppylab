/** Internal capability contract, not a PAP endpoint or model tool. */
import { abortable } from "./cancellation.ts";
import type { ChannelWork } from "./lifecycle.ts";
import { privateProjection, type QuestionPort } from "./private-question.ts";

type Ref = Readonly<{ id: string; revision: string }>;
export type Reply = Ref & Readonly<{ option: string; attempt: string }>;
export type Attempt = Reply & Readonly<{ binding: string; generation: string }>;
export type Delivery = {
  kind: "clarification";
  revision: string;
  expiresAt: number;
  optionIds: readonly string[];
  view: unknown;
};

/** Trusted adapter: binding identifies service + workspace; generation is
 * an opaque account incarnation stable across restart, never across logout.
 * The host must enforce personal audience and bind revision to task, policy,
 * content and expiry. These properties cannot be inferred from a payload. */
export type InboxService = {
  readonly binding: string;
  readonly generation: string;
  current(): boolean;
  list(
    cursor: string | undefined,
    signal: AbortSignal,
  ): Promise<{
    snapshot: string;
    refs: readonly Ref[];
    next?: string;
  }>;
  read(ref: Ref, signal: AbortSignal): Promise<Delivery | undefined>;
  commit(reply: Reply, signal: AbortSignal): Promise<"accepted" | "stale">;
};

/** Host-owned protected store. reserve is insert-if-absent by binding,
 * generation, item and revision. Return only after durable commit. */
export type ReplyJournal = {
  pending(binding: string, generation: string): readonly Attempt[];
  reserve(record: Attempt): boolean;
  removeExact(record: Attempt): void;
};

function token(value: unknown): value is string {
  return typeof value === "string" && value.length <= 256 && !!value.trim();
}

function decode(ref: Ref, row?: Delivery) {
  if (
    row?.kind !== "clarification" ||
    row.revision !== ref.revision ||
    !Number.isSafeInteger(row.expiresAt)
  )
    return;
  const view = privateProjection(row.view);
  if (
    !view ||
    view.card.questionId !== ref.id ||
    !Array.isArray(row.optionIds) ||
    row.optionIds.length !== view.card.options.length ||
    !Array.from(row.optionIds).every(token) ||
    new Set(row.optionIds).size !== row.optionIds.length
  )
    return;
  return { ...view, expiresAt: row.expiresAt, ids: [...row.optionIds] };
}

export function serviceInbox(
  session: ChannelWork,
  host: InboxService,
  journal: ReplyJournal,
) {
  const { binding, generation } = host;
  if (!token(binding) || !token(generation))
    throw Error("Missing inbox binding");
  const current = () =>
    session.isCurrent() &&
    host.binding === binding &&
    host.generation === generation &&
    host.current();
  function guard(signal: AbortSignal) {
    signal.throwIfAborted();
    if (!current()) throw Error("Inbox binding lost");
  }
  function attempts() {
    if (!current()) return [];
    const rows = journal.pending(binding, generation);
    if (
      rows.length > 20 ||
      rows.some(
        (r) =>
          r.binding !== binding ||
          r.generation !== generation ||
          ![r.id, r.revision, r.attempt, r.option].every(token),
      )
    )
      throw Error("Invalid reply journal");
    return rows.map((row) => Object.freeze({ ...row }));
  }
  function port(ref: Ref): QuestionPort {
    let identity: string | undefined;
    let ids: string[] | undefined;
    let expiresAt = 0;
    return {
      current,
      async read(signal) {
        guard(signal);
        const item = decode(ref, await host.read(ref, signal));
        guard(signal);
        if (!item || (item.answer === null && Date.now() >= item.expiresAt))
          return;
        const snapshot = JSON.stringify([item.card, item.ids, item.expiresAt]);
        if (identity && identity !== snapshot) return;
        identity = snapshot;
        ids = item.ids;
        expiresAt = item.expiresAt;
        // Project only the validated fields; no source-supplied callbacks.
        return {
          ...item.card,
          confirmation: false,
          status: item.answer === null ? "pending" : "answered",
          answer: item.answer,
          answeredAtIso: item.answeredAtIso,
        };
      },
      async answer(expected, choice, signal) {
        guard(signal);
        const option = ids?.[expected.options.indexOf(choice)];
        if (!option || Date.now() >= expiresAt) return "stale";
        const reply = Object.freeze({
          ...ref,
          option,
          attempt: crypto.randomUUID(),
        });
        const record = Object.freeze({ ...reply, binding, generation });
        if (!journal.reserve(record)) return "stale";
        guard(signal);
        const result = await host.commit(reply, signal);
        guard(signal);
        if (result !== "accepted" && result !== "stale")
          throw Error("Missing reply acknowledgement");
        journal.removeExact(record);
        return result;
      },
    };
  }
  return {
    binding,
    current,
    async pending(signal: AbortSignal) {
      const refs = new Map<string, Ref>();
      const cursors = new Set<string>();
      let cursor: string | undefined, snapshot: string | undefined;
      for (let page = 0; page < 8; page++) {
        guard(signal);
        const result = await host.list(cursor, signal);
        guard(signal);
        if (
          !token(result.snapshot) ||
          (snapshot && snapshot !== result.snapshot) ||
          !Array.isArray(result.refs) ||
          refs.size + result.refs.length > 20
        )
          throw Error("Invalid inbox page");
        snapshot = result.snapshot;
        for (const { id, revision } of result.refs) {
          if (!token(id) || !token(revision) || refs.has(id))
            throw Error("Ambiguous inbox reference");
          refs.set(id, Object.freeze({ id, revision }));
        }
        cursor = result.next;
        if (cursor === undefined) {
          for (const record of attempts())
            if (refs.get(record.id)?.revision === record.revision)
              refs.delete(record.id);
          return [...refs.values()].map(port);
        }
        if (!token(cursor) || cursors.has(cursor))
          throw Error("Invalid inbox cursor");
        cursors.add(cursor);
      }
      throw Error("Too many inbox pages");
    },
    // Recovery never invokes commit. Matching evidence does not identify the winner.
    async recover() {
      const signal = AbortSignal.any([
        session.signal,
        AbortSignal.timeout(10_000),
      ]);
      const pending = attempts();
      const results = await Promise.all(
        pending.map(async (record) => {
          const ref = Object.freeze({
            id: record.id,
            revision: record.revision,
          });
          try {
            const row = await abortable(signal, () => {
              guard(signal);
              return host.read(ref, signal);
            });
            guard(signal);
            const item = decode(ref, row);
            if (item?.answer && item.ids.includes(record.option)) {
              const match =
                item.ids[item.card.options.indexOf(item.answer)] ===
                record.option;
              return {
                ...ref,
                evidence: match
                  ? ("matching" as const)
                  : ("different" as const),
              };
            }
          } catch {
            /* Missing evidence is not non-delivery. */
          }
          return { ...ref, evidence: "unresolved" as const };
        }),
      );
      // A slow sibling read can outlive the account. Keep all attempts if
      // this generation can no longer receive the evidence it collected.
      if (!current()) return [];
      results.forEach(({ evidence }, i) => {
        if (evidence !== "unresolved") journal.removeExact(pending[i]!);
      });
      return results;
    },
  };
}
