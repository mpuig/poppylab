import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RealtimeWebRtcController,
  type RealtimeCallbacks,
} from "./realtime-voice.ts";

function harness(check: RealtimeCallbacks["checkTurnEnd"], jevTurnEnd = true) {
  const send = vi.fn<(wire: string) => void>();
  const onToolCall = vi.fn<RealtimeCallbacks["onToolCall"]>(async () => ({
    ok: true,
  }));
  const controller = new RealtimeWebRtcController({
    getOpenAiKey: () => "",
    getLanguage: () => "en",
    getVoice: () => "marin",
    jevTurnEnd,
    checkTurnEnd: check,
    getProposalKey: () => "proposal::rev",
    onLevel: vi.fn(),
    onAssistantSpeaking: vi.fn(),
    onUserSpeaking: vi.fn(),
    onUserPartialTranscript: vi.fn(),
    onUserTranscript: vi.fn(),
    onAssistantDelta: vi.fn(),
    onAssistantTranscript: vi.fn(),
    onError: vi.fn(),
    onToolCall,
  });
  // Drive server data-channel events without a microphone or live WebRTC service.
  const wire = controller as unknown as {
    running: boolean;
    dc: unknown;
    handleEvent: (raw: string) => void;
  };
  wire.running = true;
  wire.dc = { readyState: "open", send, close: vi.fn() };
  const event = (type: string, fields = {}) =>
    wire.handleEvent(JSON.stringify({ type, ...fields }));
  const speech = (id: string) => {
    event("input_audio_buffer.speech_started", { item_id: id });
    event("input_audio_buffer.speech_stopped", { item_id: id });
    event("input_audio_buffer.committed", { item_id: id });
  };
  const transcript = (id: string, text: string) =>
    event("conversation.item.input_audio_transcription.completed", {
      item_id: id,
      transcript: text,
    });
  const creates = () =>
    send.mock.calls.filter(
      ([raw]) => JSON.parse(raw).type === "response.create",
    ).length;
  const created = (id: string) =>
    event("response.created", { response: { id } });
  const tool = (id: string, status = "completed") =>
    event("response.done", {
      response: {
        id,
        status,
        output: [
          {
            type: "function_call",
            call_id: "call",
            name: "decide_proposal",
            arguments: '{"decision":"approve"}',
          },
        ],
      },
    });
  return {
    controller,
    send,
    event,
    speech,
    transcript,
    creates,
    created,
    tool,
    onToolCall,
  };
}

afterEach(() => vi.useRealTimers());

describe("Realtime Jev turn gating", () => {
  it("creates a real response once, only after commit and a complete final transcript", async () => {
    vi.useFakeTimers();
    const check = vi.fn(async () => 0.87);
    const h = harness(check);
    h.event("input_audio_buffer.speech_started", { item_id: "one" });
    h.event("input_audio_buffer.speech_stopped", { item_id: "one" });
    h.transcript("one", "When does my delivery arrive?");
    expect(h.creates()).toBe(0);
    expect(check).not.toHaveBeenCalled();
    h.event("input_audio_buffer.committed", { item_id: "one" });
    expect(h.creates()).toBe(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(check).toHaveBeenCalledWith(
      "When does my delivery arrive?",
      expect.any(AbortSignal),
    );
    expect(h.creates()).toBe(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.creates()).toBe(1);
  });

  it.each(["missing", "failed", "incomplete", "unavailable", "hung"])(
    "releases to VAD fallback for %s without duplicates",
    async (scenario) => {
      vi.useFakeTimers();
      const h = harness(
        scenario === "hung"
          ? () => new Promise(() => {})
          : async () => (scenario === "incomplete" ? 0.2 : undefined),
      );
      h.speech("one");
      if (scenario === "failed")
        h.event("conversation.item.input_audio_transcription.failed", {
          item_id: "one",
        });
      else if (scenario !== "missing") h.transcript("one", "I was thinking…");
      if (["missing", "incomplete", "hung"].includes(scenario)) {
        await vi.advanceTimersByTimeAsync(1499);
        expect(h.creates()).toBe(0);
      }
      await vi.advanceTimersByTimeAsync(1);
      expect(h.creates()).toBe(1);
      h.transcript("one", "late text");
      await vi.advanceTimersByTimeAsync(2000);
      expect(h.creates()).toBe(1);
    },
  );

  it("cancels superseded checks and neither old text nor interrupted tool calls can authorize", async () => {
    vi.useFakeTimers();
    let finish: (score: number) => void = () => {};
    const check = vi
      .fn<RealtimeCallbacks["checkTurnEnd"]>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue(0.9);
    const h = harness(check);
    h.speech("one");
    h.transcript("one", "Approve it");
    h.speech("two");
    expect(check.mock.calls[0]?.[1].aborted).toBe(true);
    finish(1);
    h.transcript("one", "Stale approval");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.creates()).toBe(0);
    h.transcript("two", "Actually make it Thursday");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.creates()).toBe(1);
    h.created("reply");
    h.speech("three");
    h.tool("reply");
    expect(h.onToolCall).not.toHaveBeenCalled();
    h.controller.stop();
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.creates()).toBe(1);
  });

  it("keeps a ready correction gated until the cancelled response clears", async () => {
    vi.useFakeTimers();
    const h = harness(async () => 0.9);
    h.speech("one");
    h.transcript("one", "Approve it");
    await vi.advanceTimersByTimeAsync(0);
    h.created("first");
    h.speech("two");
    h.transcript("two", "Wait, make it Thursday");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.creates()).toBe(1);
    expect(h.send.mock.calls.map(([raw]) => JSON.parse(raw))).toContainEqual({
      type: "response.cancel",
      response_id: "first",
    });
    h.tool("first", "cancelled");
    expect(h.creates()).toBe(2);
    expect(h.onToolCall).not.toHaveBeenCalled();
  });

  it("retains native VAD by default and grants only a single fresh transcript from the matching turn", async () => {
    const check = vi.fn(async () => 0.9);
    const h = harness(check, false);
    h.speech("one");
    h.transcript("other", "old approval");
    h.transcript("one", "latest statement");
    expect(h.creates()).toBe(0);
    expect(check).not.toHaveBeenCalled();
    h.created("native");
    h.tool("native");
    const context = h.onToolCall.mock.calls[0]?.[2];
    expect(context?.proposalKey).toBe("proposal::rev");
    expect(context?.takeTranscript()).toBe("latest statement");
    expect(context?.takeTranscript()).toBeUndefined();
    h.controller.interrupt();
    expect(context?.current()).toBe(false);
    await Promise.resolve();
    expect(h.creates()).toBe(0);
  });

  it("does not dispatch function calls from cancelled responses or use a transcript after it ages out", () => {
    vi.useFakeTimers();
    const h = harness(async () => 0.9, false);
    h.speech("one");
    h.transcript("one", "approve it");
    h.created("native");
    h.tool("native", "cancelled");
    expect(h.onToolCall).not.toHaveBeenCalled();
    h.created("later");
    vi.spyOn(performance, "now").mockReturnValueOnce(
      performance.now() + 13_000,
    );
    h.tool("later");
    expect(h.onToolCall.mock.calls[0]?.[2].takeTranscript()).toBeUndefined();
    vi.restoreAllMocks();
    h.controller.stop();
  });
});
