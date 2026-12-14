import { ChannelSession } from "@poppy-lab/pap-channel";
import { describe, expect, it, vi } from "vitest";
import type { ConversationState, Proposal } from "../../shared/types.ts";
import { canSendConversationMessage } from "./voice-approval.ts";
import { VoiceConversationCoordinator } from "./voice-conversation-coordinator.ts";

const initial: ConversationState = {
  id: "thread",
  active: true,
  companies: [],
  removed: [],
  proposals: [],
  messages: [{ from: "agent", text: "Initial transcript" }],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function open() {
  const channel = new ChannelSession();
  const scope = channel.switchConversation(initial.id);
  const onState = vi.fn<(state: ConversationState | null) => void>();
  const onEnd = vi.fn();
  const coordinator = new VoiceConversationCoordinator(channel, onState, onEnd);
  coordinator.setConversation(initial);
  const { receive, unavailable } = coordinator.observe(scope, initial.id)!;
  return { channel, scope, coordinator, receive, unavailable, onState, onEnd };
}

describe("VoiceConversationCoordinator", () => {
  it("publishes proposal replies before the next dispatch without accepting a reply transcript", async () => {
    const { coordinator, receive } = open();
    const proposal: Proposal = {
      id: "operation",
      revision: "opaque",
      company: { name: "Company", origin: "https://company.example" },
      spoken: "Review exact terms",
      terms: {},
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      state: "proposed",
    };
    const first = coordinator.enqueueMutation(async () => ({
      state: {
        ...initial,
        proposals: [proposal],
        messages: [{ from: "agent", text: "Do not replay" }],
      },
    }));
    const send = vi.fn(async () => ({ state: initial }));
    const next = coordinator.enqueueMutation(() =>
      canSendConversationMessage(coordinator.state, initial.id)
        ? send()
        : Promise.resolve(undefined),
    );
    await Promise.all([first, next]);
    expect(send).not.toHaveBeenCalled();
    expect(coordinator.state?.messages).toEqual(initial.messages);
    expect(coordinator.state?.proposals).toEqual([proposal]);
    const update = receive({
      type: "proposal.updated",
      proposal: { ...proposal, state: "declined" },
    });
    expect(update?.authoritative.proposals[0]?.state).toBe("declined");
    expect(canSendConversationMessage(coordinator.state, initial.id)).toBe(
      true,
    );
  });

  it("ends the generation once and does not let an in-flight reply or queued turn resurrect it", async () => {
    const { coordinator, receive, scope, onEnd, onState } = open();
    const entered = deferred<AbortSignal>();
    const reply = deferred<{ state: ConversationState }>();
    const first = coordinator.enqueueMutation(async (signal) => {
      entered.resolve(signal);
      return reply.promise;
    });
    const signal = await entered.promise;
    const next = vi.fn(async () => ({ state: initial }));
    const queued = coordinator.enqueueMutation(next);
    const keptUntil = Date.now() + 60_000;
    receive({ type: "conversation.ended", keptUntil });
    expect(coordinator.state?.keptUntil).toBe(keptUntil);
    expect(signal.aborted).toBe(true);
    expect(scope.isCurrent()).toBe(false);
    expect(coordinator.continuation).toBeNull();
    expect(coordinator.state?.active).toBe(false);
    reply.resolve({ state: initial });
    await expect(first).resolves.toBeUndefined();
    await expect(queued).resolves.toBeUndefined();
    expect(receive({ type: "state", state: initial })).toBeUndefined();
    expect(onEnd).toHaveBeenCalledOnce();
    expect(onState).toHaveBeenCalledTimes(2);
    expect(next).not.toHaveBeenCalled();
  });

  it("clears a missing conversation and retires its work only once", async () => {
    const { coordinator, unavailable, scope, onEnd, onState } = open();
    const entered = deferred<AbortSignal>();
    const reply = deferred<{ state: ConversationState }>();
    const pending = coordinator.enqueueMutation(async (signal) => {
      entered.resolve(signal);
      return reply.promise;
    });
    const signal = await entered.promise;
    expect(unavailable()).toBe(true);
    expect(unavailable()).toBe(false);
    expect(scope.isCurrent()).toBe(false);
    expect(signal.aborted).toBe(true);
    expect(coordinator.continuation).toBeNull();
    reply.resolve({ state: initial });
    await expect(pending).resolves.toBeUndefined();
    expect(onState).toHaveBeenLastCalledWith(null);
    expect(coordinator.state).toBeNull();
    expect(onEnd).toHaveBeenCalledOnce();
  });

  it("ignores a missing notification from a superseded same-ID scope", () => {
    const { channel, coordinator, unavailable, onEnd } = open();
    const replacement = channel.switchConversation(initial.id);
    coordinator.setConversation({ ...initial, messages: [] });
    expect(unavailable()).toBe(false);
    expect(replacement.isCurrent()).toBe(true);
    expect(coordinator.state).toEqual({ ...initial, messages: [] });
    expect(onEnd).not.toHaveBeenCalled();
  });

  it("isolates a same-ID replacement from the previous stream and a stalled reply", async () => {
    const { channel, coordinator, receive } = open();
    const started = deferred<void>();
    const oldReply = deferred<{ state: ConversationState }>();
    const old = coordinator.enqueueMutation(() => {
      started.resolve();
      return oldReply.promise;
    });
    await started.promise;
    channel.switchConversation(initial.id);
    const replacement = { ...initial, messages: [] };
    coordinator.setConversation(replacement);
    expect(receive({ type: "state", state: initial })).toBeUndefined();
    await expect(
      coordinator.enqueueMutation(async () => ({ state: replacement })),
    ).resolves.toEqual({ state: replacement });
    oldReply.resolve({ state: { ...initial, active: false } });
    await expect(old).resolves.toBeUndefined();
    expect(coordinator.state).toEqual(replacement);
  });

  it("accepts an ended mutation reply only from the live voice turn", async () => {
    const { coordinator, scope, onEnd } = open();
    const voice = new AbortController();
    const ended = {
      state: {
        ...initial,
        active: false,
        messages: [{ from: "agent" as const, text: "Final state" }],
      },
    };
    await expect(
      coordinator.enqueueMutation(async () => {
        voice.abort();
        return ended;
      }, voice.signal),
    ).resolves.toBeUndefined();
    expect(scope.isCurrent()).toBe(true);
    expect(coordinator.state?.active).toBe(true);
    await expect(
      coordinator.enqueueMutation(async () => ended),
    ).resolves.toBeUndefined();
    expect(scope.isCurrent()).toBe(false);
    expect(coordinator.state).toEqual(ended.state);
    expect(onEnd).toHaveBeenCalledOnce();
  });
});
