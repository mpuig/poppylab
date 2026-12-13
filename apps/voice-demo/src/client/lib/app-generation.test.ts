import { describe, expect, it, vi } from "vitest";
import { AppGeneration } from "./app-generation.ts";

describe("AppGeneration", () => {
  it("discards late account and inbox results after a session reset and replacement", async () => {
    const generation = new AppGeneration();
    const commit = vi.fn();
    const current = generation.captureSession();
    const response = Promise.resolve("old account / inbox contents").then(
      (value) => {
        if (current()) commit(value);
      },
    );
    generation.resetSession();
    expect(generation.captureSession()()).toBe(true);
    await response;
    expect(commit).not.toHaveBeenCalled();
  });

  it("invalidates in-flight and queued conversation work even after switching back", async () => {
    const generation = new AppGeneration();
    const session = generation.captureSession();
    const current = generation.captureConversation();
    const applyLateResult = vi.fn();
    const dispatchQueuedFollowUp = vi.fn();
    const inFlight = Promise.resolve().then(() => {
      if (current()) applyLateResult();
    });
    const queued = inFlight.then(() => {
      if (current()) dispatchQueuedFollowUp();
    });
    generation.switchConversation();
    generation.switchConversation();
    await queued;
    expect(applyLateResult).not.toHaveBeenCalled();
    expect(dispatchQueuedFollowUp).not.toHaveBeenCalled();
    expect(session()).toBe(true);
  });

  it("also invalidates conversation work when the session ends", () => {
    const generation = new AppGeneration();
    const current = generation.captureConversation();
    generation.resetSession();
    expect(current()).toBe(false);
  });
});
