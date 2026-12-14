import { afterEach, expect, it, vi } from "vitest";
import { runDiscoveryTool } from "./voice-discovery-tools.ts";
import type { VoiceToolCall } from "./voice-tools.ts";
import type { VoiceSettingsRef } from "./voice-coordinator-types.ts";

afterEach(() => vi.unstubAllGlobals());

it.each(["web_search", "read_webpage", "search_poppy_directory"])(
  "cancels %s even when transport ignores abort",
  async (name) => {
    const turn = new AbortController();
    const interrupted = { ok: false, error: "Interrupted" };
    const finishStep = vi.fn();
    const call = {
      args: { query: "test", url: "https://example.org" },
      context: { signal: turn.signal },
      current: () => !turn.signal.aborted,
      currentConversation: () => true,
      interrupted,
      finishStep,
      handleSessionError: vi.fn(),
    } as unknown as VoiceToolCall;
    const setTurnBusy = vi.fn();
    const request = vi.fn(
      (_url: string, _init: RequestInit) => new Promise<Response>(() => {}),
    );
    vi.stubGlobal("fetch", request);
    const pending = runDiscoveryTool(name, call, {
      turn: { setTurnBusy, setDirectoryOrigins: vi.fn() },
      settingsRef: { current: {} } as VoiceSettingsRef,
      languageRef: { current: "en" },
    });
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    const signal = request.mock.calls[0]![1].signal;
    expect(signal?.aborted).toBe(false);
    turn.abort();
    await expect(pending).resolves.toBe(interrupted);
    expect(signal?.aborted).toBe(true);
    expect(setTurnBusy).toHaveBeenLastCalledWith(false);
    expect(finishStep).not.toHaveBeenCalled();
  },
);
