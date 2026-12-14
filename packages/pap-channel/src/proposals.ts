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

type Overlay<P> = { proposal: P; predecessors: Set<string>; observed: boolean };
const decision = (p: ChannelProposal) =>
  JSON.stringify([p.revision, p.state, p.expiresAt]);
const revision = (p: ChannelProposal) => JSON.stringify([p.revision]);
const precedes = (overlay: Overlay<ChannelProposal>, p: ChannelProposal) =>
  overlay.predecessors.has(decision(p)) ||
  overlay.predecessors.has(revision(p));

/** Keep the transport reducer's ordered view separate from mutation-only proposal updates. */
export class ProposalReconciler<P extends ChannelProposal> {
  private streamed = new Map<string, P>();
  private overlay = new Map<string, Overlay<P>>();
  private removed = new Set<string>();
  private publication = 0;

  get proposals(): P[] {
    const view = new Map(this.streamed);
    for (const [key, update] of this.overlay) view.set(key, update.proposal);
    return [...view.values()];
  }

  observe(proposals: readonly P[], removed: readonly string[] = []): P[] {
    this.streamed = bySlot(proposals);
    this.removed = new Set(removed);
    for (const [key, update] of this.overlay) {
      const seen = this.streamed.get(key);
      if (
        this.removed.has(update.proposal.company.origin) ||
        (seen
          ? sameDecision(seen, update.proposal) || !precedes(update, seen)
          : update.observed)
      ) {
        this.overlay.delete(key);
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
    return {
      publish: (proposals) => {
        if (version !== this.publication) return this.proposals;
        this.publication++;
        for (const p of proposals) {
          if (this.removed.has(p.company.origin)) continue;
          const key = slot(p);
          const prior = baseline.get(key);
          const was = streamed.get(key);
          const seen = this.streamed.get(key);
          const overlay = this.overlay.get(key);
          if (
            sameDecision(p, prior) ||
            sameDecision(p, seen) ||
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
          const predecessors = new Set(overlay?.predecessors);
          for (const previous of [prior, seen]) {
            if (!previous) continue;
            predecessors.add(
              previous.revision === p.revision
                ? decision(previous)
                : revision(previous),
            );
          }
          this.overlay.set(key, {
            proposal: p,
            predecessors,
            observed: seen !== undefined,
          });
        }
        return this.proposals;
      },
    };
  }
}
