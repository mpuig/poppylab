export type ProposalRef = {
  company: string;
  proposal: string;
  revision: string;
};
export type ChannelProposal = {
  company: { origin: string };
  id: string;
  revision: string;
  state: string;
  expiresAt: string;
  changedAt?: number | undefined;
};
export type ProposalPresence = "active" | "removed" | "unknown";
export type ProposalAction =
  "approve" | "decline" | "wait" | "retry" | "settle";

export const proposalRef = (p: ChannelProposal): ProposalRef => ({
  company: p.company.origin,
  proposal: p.id,
  revision: p.revision,
});

export function findProposal<P extends ChannelProposal>(
  proposals: readonly P[],
  ref: ProposalRef,
): P | undefined {
  return proposals.find(
    (p) =>
      p.company.origin === ref.company &&
      p.id === ref.proposal &&
      p.revision === ref.revision,
  );
}

export function isPendingProposal(p: ChannelProposal, now: number): boolean {
  return p.state === "proposed" && Date.parse(p.expiresAt) > now;
}

export function hasPendingProposal(
  active: boolean,
  proposals: readonly ChannelProposal[],
  now: number,
): boolean {
  return active && proposals.some((p) => isPendingProposal(p, now));
}

export function canDecideProposal(
  conversation: { id: string; active: boolean } | null,
  id: string,
  proposals: readonly ChannelProposal[],
  ref: ProposalRef,
  presence: ProposalPresence,
  action: ProposalAction,
  now: number,
): boolean {
  if (!conversation?.active || conversation.id !== id || presence !== "active")
    return false;
  const p = findProposal(proposals, ref);
  return (
    !!p &&
    (action === "retry" || action === "settle"
      ? p.state === "uncertain"
      : isPendingProposal(p, now))
  );
}

const slot = (p: ChannelProposal) => JSON.stringify([p.company.origin, p.id]);
const sameDecision = (
  a: ChannelProposal | undefined,
  b: ChannelProposal | undefined,
) =>
  a?.revision === b?.revision &&
  a?.state === b?.state &&
  a?.expiresAt === b?.expiresAt;
const bySlot = <P extends ChannelProposal>(proposals: readonly P[]) =>
  new Map(proposals.map((p) => [slot(p), p]));

type Overlay<P> = {
  proposal: P;
  predecessorRevisions: Set<string>;
  predecessorDecisions: Set<string>;
  observed: boolean;
};
const decision = (p: ChannelProposal) =>
  JSON.stringify([p.revision, p.state, p.expiresAt]);
// Only compare server change markers within the same opaque revision.
// A retry can hand the same terms back while SSE skips the uncertain state.
function newer(a: ChannelProposal | undefined, b: ChannelProposal) {
  return (
    a?.revision === b.revision &&
    typeof a.changedAt === "number" &&
    typeof b.changedAt === "number" &&
    Number.isFinite(a.changedAt) &&
    Number.isFinite(b.changedAt) &&
    a.changedAt > b.changedAt
  );
}
const precedes = (overlay: Overlay<ChannelProposal>, p: ChannelProposal) =>
  (overlay.predecessorDecisions.has(decision(p)) &&
    !newer(p, overlay.proposal)) ||
  overlay.predecessorRevisions.has(p.revision);

const MAX_PREDECESSORS_PER_SLOT = 32;
function rememberPredecessor(predecessors: Set<string>, value: string) {
  predecessors.delete(value);
  predecessors.add(value);
  if (predecessors.size > MAX_PREDECESSORS_PER_SLOT)
    predecessors.delete(predecessors.values().next().value!);
}

/** Keep the transport reducer's ordered view separate from mutation-only proposal updates. */
export class ProposalReconciler<P extends ChannelProposal> {
  private streamed = new Map<string, P>();
  private overlay = new Map<string, Overlay<P>>();
  private confirmedPredecessors = new Map<string, Set<string>>();
  private removed = new Set<string>();
  private publication = 0;
  private withdrawnDuringMutation: Set<string> | undefined;

  get proposals(): P[] {
    const view = new Map(this.streamed);
    for (const [key, update] of this.overlay) view.set(key, update.proposal);
    return [...view.values()];
  }

  /** Forget tentative decisions for these companies before reducing a privacy boundary. */
  invalidateOrigins(origins: ReadonlySet<string>): void {
    for (const [key, { proposal }] of this.overlay) {
      if (origins.has(proposal.company.origin)) this.overlay.delete(key);
    }
    for (const [key, proposal] of this.streamed) {
      if (origins.has(proposal.company.origin))
        this.confirmedPredecessors.delete(key);
    }
  }

  /** A stream-opening snapshot can establish absence even for an unseen overlay. */
  observe(
    proposals: readonly P[],
    removed: readonly string[] = [],
    { snapshot = false }: { snapshot?: boolean } = {},
  ): P[] {
    const previous = this.streamed;
    this.streamed = bySlot(proposals);
    this.removed = new Set(removed);
    if (this.withdrawnDuringMutation) {
      for (const key of previous.keys()) {
        if (!this.streamed.has(key)) this.withdrawnDuringMutation.add(key);
      }
    }
    for (const [key, predecessors] of this.confirmedPredecessors) {
      const seen = this.streamed.get(key);
      if (!seen || this.removed.has(seen.company.origin))
        this.confirmedPredecessors.delete(key);
      else predecessors.delete(seen.revision);
    }
    for (const [key, update] of this.overlay) {
      const seen = this.streamed.get(key);
      if (
        this.removed.has(update.proposal.company.origin) ||
        (seen
          ? sameDecision(seen, update.proposal) || !precedes(update, seen)
          : snapshot || update.observed)
      ) {
        this.overlay.delete(key);
        // SSE acknowledging the overlay doesn't make old mutation snapshots fresh.
        if (
          seen &&
          !this.removed.has(seen.company.origin) &&
          seen.revision === update.proposal.revision
        ) {
          const predecessors =
            this.confirmedPredecessors.get(key) ?? new Set<string>();
          for (const previous of update.predecessorRevisions)
            rememberPredecessor(predecessors, previous);
          this.confirmedPredecessors.set(key, predecessors);
        }
      } else if (seen) {
        update.observed = true;
      }
    }
    return this.proposals;
  }

  /** Take this baseline at dispatch (inside the serial queue), not at enqueue time. */
  beginMutation(): { publish(proposals: readonly P[]): P[] } {
    const baseline = bySlot(this.proposals);
    const streamed = this.streamed;
    const version = ++this.publication;
    const withdrawn = new Set<string>();
    this.withdrawnDuringMutation = withdrawn;
    return {
      publish: (proposals) => {
        if (version !== this.publication) return this.proposals;
        this.publication++;
        this.withdrawnDuringMutation = undefined;
        for (const p of proposals) {
          if (this.removed.has(p.company.origin)) continue;
          const key = slot(p);
          const prior = baseline.get(key);
          const was = streamed.get(key);
          const seen = this.streamed.get(key);
          const overlay = this.overlay.get(key);
          if (
            // The slot may have appeared and disappeared since dispatch.
            withdrawn.has(key) ||
            // An unseen overlay may have been withdrawn by a fresh snapshot.
            (prior && !seen && !overlay) ||
            newer(seen, p) ||
            newer(prior, p) ||
            sameDecision(p, prior) ||
            sameDecision(p, seen) ||
            this.confirmedPredecessors.get(key)?.has(p.revision) ||
            (overlay && precedes(overlay, p))
          )
            continue;
          // A removal or a competing ordered revision wins. Progress on the
          // prior revision need not hide a replacement revision in the reply.
          if (
            !sameDecision(was, seen) &&
            !sameDecision(prior, seen) &&
            !(
              seen &&
              seen.revision === prior?.revision &&
              p.revision !== seen.revision
            )
          )
            continue;
          const predecessorRevisions = new Set(overlay?.predecessorRevisions);
          const predecessorDecisions = new Set(overlay?.predecessorDecisions);
          for (const previous of [prior, seen]) {
            if (!previous) continue;
            if (previous.revision === p.revision)
              rememberPredecessor(predecessorDecisions, decision(previous));
            else rememberPredecessor(predecessorRevisions, previous.revision);
          }
          this.overlay.set(key, {
            proposal: p,
            predecessorDecisions,
            predecessorRevisions,
            observed: seen !== undefined,
          });
        }
        return this.proposals;
      },
    };
  }
}
