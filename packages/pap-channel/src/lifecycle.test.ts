import { describe, expect, it, vi } from "vitest";
import { ChannelSession } from "./index.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

describe("ChannelSession", () => {
  it("does not let a first response adopt after a blank reset or end", async () => {
    for (const stop of ["reset", "end"]) {
      const channel = new ChannelSession();
      const original = channel.conversation;
      const reply = deferred<string>();
      const first = original.enqueue(async () => await reply.promise);
      if (stop === "reset") channel.resetSession();
      else channel.endConversation(original);
      expect(original.signal.aborted).toBe(true);
      expect(original.isCurrent()).toBe(false);
      expect(await first).toBeUndefined();
      reply.resolve("late");
      expect(channel.adopt(original, "late")).toBeUndefined();
      expect(channel.conversation.id).toBeUndefined();
      if (stop === "end") {
        expect(channel.conversation.phase).toBe("ended");
        const login = vi.fn();
        await channel.conversation.enqueue(login);
        expect(login).not.toHaveBeenCalled();
        expect(channel.adopt(channel.conversation, "late")).toBeUndefined();
        expect(channel.beginReplacement()).toBeDefined();
      }
    }
  });

  it("adopts a new ID once and keeps same-ID mutations in their generation", () => {
    const channel = new ChannelSession();
    const session = channel.session;
    const empty = channel.conversation;
    const first = channel.adopt(empty, "one")!;
    expect(first.id).toBe("one");
    expect(channel.adopt(first, "one")).toBe(first);
    expect(channel.adopt(empty, "two")).toBeUndefined();
    expect(session.isCurrent()).toBe(true);
    channel.resetSession("one");
    expect(session.isCurrent()).toBe(false);
    expect(first.isCurrent()).toBe(false);
    expect(channel.conversation.phase).toBe("opening");
  });

  it("keeps the old conversation during replacement and rejects superseded or canceled loads", () => {
    const channel = new ChannelSession();
    const original = channel.adopt(channel.conversation, "one")!;
    const interrupted = new AbortController();
    const firstLoad = channel.beginReplacement(interrupted.signal);
    interrupted.abort();
    expect(firstLoad.commit("two")).toBeUndefined();
    expect(channel.conversation).toBe(original);
    const later = channel.beginReplacement();
    const latest = channel.beginReplacement();
    expect(later.signal.aborted).toBe(true);
    expect(later.commit("three")).toBeUndefined();
    expect(original.isCurrent()).toBe(true);
    expect(latest.commit("four")?.id).toBe("four");
    expect(original.isCurrent()).toBe(false);
    const oldSessionLoad = channel.beginReplacement();
    channel.resetSession();
    expect(oldSessionLoad.commit("five")).toBeUndefined();
  });

  it("composes parent cancellation without AbortSignal.any and detaches the parent on commit", () => {
    const any = vi.spyOn(AbortSignal, "any").mockImplementation(() => {
      throw new Error("AbortSignal.any is unavailable");
    });
    try {
      const channel = new ChannelSession();
      const parent = new AbortController();
      const add = vi.spyOn(parent.signal, "addEventListener");
      const remove = vi.spyOn(parent.signal, "removeEventListener");
      const replacement = channel.beginReplacement(parent.signal);
      expect(replacement.isCurrent()).toBe(true);
      expect(replacement.commit("saved")?.id).toBe("saved");
      expect(replacement.signal.aborted).toBe(true);
      expect(remove).toHaveBeenCalledWith("abort", add.mock.calls[0]?.[1]);
      parent.abort("parent canceled");
      const canceled = channel.beginReplacement(parent.signal);
      expect(canceled.signal.reason).toBe("parent canceled");
      expect(canceled.commit("other")).toBeUndefined();
      expect(any).not.toHaveBeenCalled();
    } finally {
      any.mockRestore();
    }
  });

  it("preserves the opening snapshot or blocks mutation until a complete retry", async () => {
    const channel = new ChannelSession();
    const scope = channel.switchConversation("saved", "opening");
    const opening = scope.beginRestore()!;
    const write = vi.fn();
    expect(scope.beginMutation()).toBe(false);
    expect(await scope.enqueue(write)).toBeUndefined();
    expect(opening.isCurrent()).toBe(true);
    expect(opening.finish(false)).toBe(true);
    expect(scope.phase).toBe("restore-failed");
    expect(scope.beginMutation()).toBe(false);
    const retry = scope.beginRestore()!;
    expect(opening.finish(true)).toBe(false);
    expect(retry.finish(true)).toBe(true);
    expect(scope.phase).toBe("open");
    expect(scope.beginMutation()).toBe(true);
    expect(write).not.toHaveBeenCalled();
  });

  it("invalidates older reads on a newer restore, mutation or end", () => {
    const channel = new ChannelSession();
    const scope = channel.switchConversation("saved");
    const older = scope.beginRestore()!;
    const newer = scope.beginRestore()!;
    expect(older.signal.aborted).toBe(true);
    expect(older.finish(true)).toBe(false);
    expect(scope.beginMutation()).toBe(true);
    expect(newer.signal.aborted).toBe(true);
    const beforeEnd = scope.beginRestore()!;
    const ended = channel.endConversation(scope)!;
    expect(beforeEnd.finish(true)).toBe(false);
    expect(ended.id).toBe("saved");
    expect(ended.beginMutation()).toBe(false);
    expect(ended.beginRestore()?.finish(true)).toBe(true);
    expect(ended.phase).toBe("ended");
  });

  it("serializes same-generation work but does not wait for a hung generation", async () => {
    const channel = new ChannelSession();
    const old = channel.switchConversation("one");
    const hung = deferred<number>();
    const running = vi.fn(() => hung.promise);
    const waiting = vi.fn();
    const first = old.enqueue(running);
    const second = old.enqueue(waiting);
    await vi.waitFor(() => expect(running).toHaveBeenCalledOnce());
    expect(waiting).not.toHaveBeenCalled();
    const next = channel.switchConversation("two");
    expect(await first).toBeUndefined();
    expect(await second).toBeUndefined();
    expect(await next.enqueue(() => 7)).toBe(7);
    hung.resolve(2);
    expect(waiting).not.toHaveBeenCalled();
  });

  it("does not poison the queue on a live failure", async () => {
    const scope = new ChannelSession().conversation;
    const failed = scope.enqueue(() => Promise.reject(new Error("failed")));
    const next = scope.enqueue(() => "next");
    await expect(failed).rejects.toThrow("failed");
    expect(await next).toBe("next");
  });
});
