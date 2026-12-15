import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AgentEvent,
  CompanyState,
  ConversationState,
  PendingItem,
  Proposal,
} from "../../shared/types.ts";
import { PendingReader } from "@poppy-lab/pap-channel";
import { affectsPendingInbox } from "./pending-inbox.ts";

const company: CompanyState = {
  origin: "https://example.com",
  name: "Example",
  url: "https://example.com",
  signedIn: false,
  signingIn: false,
  consentVersion: 0,
  accessLost: false,
  direct: { open: false, invitation: null },
};
const proposal: Proposal = {
  company,
  id: "p1",
  revision: "r1",
  state: "proposed",
  terms: {},
  expiresAt: "2030-01-01T00:00:00.000Z",
  spoken: "Example asks you to approve a change.",
};
const state: ConversationState = {
  active: true,
  id: "c1",
  companies: [company],
  removed: [],
  proposals: [proposal],
  messages: [],
};
const oldItems: PendingItem[] = [
  {
    conversation: "c1",
    kind: "proposal",
    text: "Approve or decline",
    proposal: { id: "p1", revision: "r1" },
  },
];
const newItems: PendingItem[] = [
  {
    ...oldItems[0]!,
    proposal: { id: "p1", revision: "r2" },
  },
];

function pendingReader() {
  return {
    load: vi.fn<() => Promise<PendingItem[]>>().mockResolvedValue(newItems),
    publish: vi.fn(),
    onError: vi.fn(),
  };
}

function unresolvedRead() {
  let resolve!: (items: PendingItem[]) => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<PendingItem[]>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

afterEach(() => vi.useRealTimers());

describe("Voice pending inbox", () => {
  it("invalidates on committed SSE changes even when array lengths don't change", () => {
    const events: AgentEvent[] = [
      { type: "state", state }, // opening/reconnection snapshot
      { type: "proposal.replaced", proposal: { ...proposal, revision: "r2" } },
      {
        type: "proposal.updated",
        proposal: { ...proposal, state: "declined" },
      },
      { type: "proposal.expired", proposal },
      { type: "company.updated", company: { ...company, signingIn: true } },
      { type: "signin.completed", company },
      { type: "signin.failed", company },
      { type: "access.lost", company },
      { type: "signout", company },
      { type: "message", message: { from: "agent", text: "Which company?" } },
      {
        type: "messages.changed",
        start: 0,
        deleteCount: 1,
        messages: [{ from: "agent", text: "The question has been answered." }],
      },
      { type: "messages.replaced", state },
      { type: "conversation.ended" },
    ];
    for (const event of events) expect(affectsPendingInbox(event)).toBe(true);
    expect(
      affectsPendingInbox({ type: "session.ended", code: "session_revoked" }),
    ).toBe(false);
  });

  it("coalesces related SSE invalidations into one read", async () => {
    vi.useFakeTimers();
    const inbox = new PendingReader<PendingItem[]>(50);
    const read = pendingReader();
    inbox.invalidate(read);
    inbox.invalidate(read);
    await vi.advanceTimersByTimeAsync(10);
    inbox.invalidate(read);
    expect(read.load).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    expect(read.load).toHaveBeenCalledTimes(1);
    expect(read.publish).toHaveBeenCalledExactlyOnceWith(newItems);
  });

  it("shares the latest result across manual and voice reads without allowing an older reply to overwrite it", async () => {
    vi.useFakeTimers();
    const inbox = new PendingReader<PendingItem[]>(50);
    const old = unresolvedRead();
    const read = pendingReader();
    read.load.mockReturnValueOnce(old.promise);
    const manual = inbox.refresh(read);
    await Promise.resolve();
    inbox.invalidate(read);
    const voice = inbox.refresh(read);
    expect(voice).toBe(manual);
    await expect(voice).resolves.toEqual(newItems);
    old.resolve(oldItems);
    await vi.runAllTimersAsync();
    expect(read.load).toHaveBeenCalledTimes(2);
    expect(read.publish).toHaveBeenCalledExactlyOnceWith(newItems);
  });

  it("does not publish an invalidated voice reply while the trailing refresh is queued", async () => {
    vi.useFakeTimers();
    const inbox = new PendingReader<PendingItem[]>(50);
    const old = unresolvedRead();
    const read = pendingReader();
    read.load.mockReturnValueOnce(old.promise);
    const voice = inbox.refresh(read);
    await Promise.resolve();
    inbox.invalidate(read);
    old.resolve(oldItems);
    await Promise.resolve();
    expect(read.publish).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    await expect(voice).resolves.toEqual(newItems);
    expect(read.publish).toHaveBeenCalledExactlyOnceWith(newItems);
  });

  it("drops queued and in-flight work on session reset and releases old voice waiters", async () => {
    vi.useFakeTimers();
    const inbox = new PendingReader<PendingItem[]>(50);
    const old = unresolvedRead();
    const previous = pendingReader();
    previous.load.mockReturnValueOnce(old.promise);
    const voice = inbox.refresh(previous);
    await Promise.resolve();
    inbox.invalidate(previous);
    inbox.reset();
    const next = pendingReader();
    await expect(inbox.refresh(next)).resolves.toEqual(newItems);
    await expect(voice).resolves.toBeUndefined();
    old.reject(new Error("Old session ended"));
    await vi.runAllTimersAsync();
    expect(previous.load).toHaveBeenCalledTimes(1);
    expect(previous.publish).not.toHaveBeenCalled();
    expect(previous.onError).not.toHaveBeenCalled();
    expect(next.publish).toHaveBeenCalledExactlyOnceWith(newItems);
  });

  it("reports a failed latest refresh without serving the previous cached result", async () => {
    const inbox = new PendingReader<PendingItem[]>(50);
    const read = pendingReader();
    await inbox.refresh(read);
    const error = new Error("Offline");
    read.load.mockRejectedValueOnce(error);
    await expect(inbox.refresh(read)).resolves.toBeUndefined();
    expect(read.publish.mock.calls).toEqual([[newItems], [undefined]]);
    expect(read.onError).toHaveBeenCalledExactlyOnceWith(error);
  });
});
