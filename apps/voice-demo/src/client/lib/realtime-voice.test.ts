import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RealtimeWebRtcController,
  type RealtimeCallbacks,
} from "./realtime-voice.ts";
import { VoiceLabCapture } from "./voice-lab.ts";

function controllerHarness(
  check: RealtimeCallbacks["checkTurnEnd"],
  jevTurnEnd = true,
  beginLabTurn?: RealtimeCallbacks["beginLabTurn"],
  jevParallel = false,
) {
  const onToolCall = vi.fn<RealtimeCallbacks["onToolCall"]>(async () => ({
    ok: true,
  }));
  const onError = vi.fn();
  const onGateWaiting = vi.fn();
  const onInterruption = vi.fn();
  const onAssistantSpeaking = vi.fn();
  const controller = new RealtimeWebRtcController({
    getOpenAiKey: () => "",
    getLanguage: () => "en",
    getVoice: () => "marin",
    jevTurnEnd,
    jevParallel,
    checkTurnEnd: check,
    getProposalKey: () => "proposal::rev",
    onLevel: vi.fn(),
    onAssistantSpeaking,
    onGateWaiting,
    onInterruption,
    ...(beginLabTurn && { beginLabTurn }),
    onUserSpeaking: vi.fn(),
    onUserPartialTranscript: vi.fn(),
    onUserTranscript: vi.fn(),
    onAssistantDelta: vi.fn(),
    onAssistantTranscript: vi.fn(),
    onError,
    onToolCall,
  });
  return {
    controller,
    onError,
    onToolCall,
    onGateWaiting,
    onInterruption,
    onAssistantSpeaking,
  };
}

function harness(...args: Parameters<typeof controllerHarness>) {
  const callbacks = controllerHarness(...args);
  const { controller } = callbacks;
  const send = vi.fn<(wire: string) => void>();
  // Drive server data-channel events without a microphone or live WebRTC service.
  const wire = controller as unknown as {
    running: boolean;
    dc: unknown;
    audioEl: unknown;
    handleEvent: (raw: string) => void;
  };
  wire.running = true;
  wire.dc = { readyState: "open", send, close: vi.fn() };
  const audio = { muted: false, pause: vi.fn(), srcObject: null };
  wire.audioEl = audio;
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
  const responseRequests = () =>
    send.mock.calls
      .map(([raw]) => JSON.parse(raw))
      .filter((ev) => ev.type === "response.create");
  let acknowledged = 0;
  const created = (id: string, native = false) => {
    const request = !native && responseRequests()[acknowledged];
    if (request) acknowledged += 1;
    event("response.created", {
      response: { id, metadata: request ? request.response.metadata : null },
    });
  };
  const tool = (id: string, status = "completed", name = "decide_proposal") =>
    event("response.done", {
      response: {
        id,
        status,
        output: [
          {
            type: "function_call",
            call_id: "call",
            name,
            arguments: '{"decision":"approve"}',
          },
        ],
      },
    });
  return {
    ...callbacks,
    send,
    event,
    speech,
    transcript,
    creates,
    created,
    responseRequests,
    tool,
    audio,
  };
}

afterEach(() => vi.useRealTimers());

class SimulatedDataChannel {
  readyState = "connecting";
  onopen: (() => void) | null = null;
  send = vi.fn<(wire: string) => void>();

  open() {
    this.readyState = "open";
    this.onopen?.();
  }

  close() {
    this.readyState = "closed";
  }

  messages() {
    return this.send.mock.calls.map(([raw]) => JSON.parse(raw));
  }
}

function startupHarness() {
  const channels: SimulatedDataChannel[] = [];
  const setRemoteDescription = vi.fn<() => Promise<void>>().mockResolvedValue();
  vi.stubGlobal(
    "RTCPeerConnection",
    class {
      createDataChannel() {
        const channel = new SimulatedDataChannel();
        channels.push(channel);
        return channel;
      }
      async createOffer() {
        return { sdp: "offer" };
      }
      setLocalDescription = vi.fn().mockResolvedValue(undefined);
      setRemoteDescription = setRemoteDescription;
      close = vi.fn();
    },
  );
  vi.stubGlobal("navigator", {
    mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) },
  });
  vi.stubGlobal(
    "AudioContext",
    class {
      createMediaStreamSource() {
        return { connect: vi.fn() };
      }
      createAnalyser() {
        return {};
      }
      close = vi.fn().mockResolvedValue(undefined);
    },
  );
  vi.stubGlobal("document", { createElement: () => ({ pause: vi.fn() }) });
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal("fetch", async (url: string) =>
    url === "/api/realtime/session"
      ? Response.json({ token: "ephemeral", instructions: "base" })
      : new Response("answer"),
  );
  return {
    controller: controllerHarness(async () => 1).controller,
    channels,
    setRemoteDescription,
  };
}

function liveStateUpdate(summary: string) {
  return {
    type: "session.update",
    session: {
      type: "realtime",
      instructions: summary
        ? `base\n\n<live_state>\n${summary}\n</live_state>`
        : "base",
    },
  };
}

describe("Realtime updateLiveState", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends only the latest summary when the channel opens after startup", async () => {
    const { controller, channels } = startupHarness();
    await controller.start();
    const channel = channels[0]!;
    controller.updateLiveState("Connected companies: Juniper");
    controller.updateLiveState("Connected companies: Juniper, Lantern");
    expect(channel.send).not.toHaveBeenCalled();
    channel.open();
    controller.updateLiveState(" Connected companies: Juniper, Lantern ");
    expect(channel.messages()).toEqual([
      liveStateUpdate("Connected companies: Juniper, Lantern"),
    ]);
  });

  it("flushes on startup completion if the channel opened first", async () => {
    const { controller, channels, setRemoteDescription } = startupHarness();
    let finishStartup!: () => void;
    setRemoteDescription.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishStartup = resolve;
      }),
    );
    const start = controller.start();
    controller.updateLiveState("Connected companies: Juniper");
    await vi.waitFor(() => expect(setRemoteDescription).toHaveBeenCalledOnce());
    const channel = channels[0]!;
    channel.open();
    expect(channel.send).not.toHaveBeenCalled();
    finishStartup();
    await start;
    expect(channel.messages()).toEqual([
      liveStateUpdate("Connected companies: Juniper"),
    ]);
  });

  it("drops a cleared pending summary and restores base instructions after a sent summary", async () => {
    const { controller, channels } = startupHarness();
    await controller.start();
    const channel = channels[0]!;
    controller.updateLiveState("Connected companies: Juniper");
    controller.updateLiveState("");
    channel.open();
    expect(channel.send).not.toHaveBeenCalled();

    controller.updateLiveState("Connected companies: Juniper");
    controller.updateLiveState("   ");
    controller.updateLiveState("");
    expect(channel.messages()).toEqual([
      liveStateUpdate("Connected companies: Juniper"),
      liveStateUpdate(""),
    ]);
  });

  it("discards pending state on stop and ignores a late open from the old channel", async () => {
    const { controller, channels } = startupHarness();
    await controller.start();
    const oldChannel = channels[0]!;
    const lateOpen = oldChannel.onopen;
    controller.updateLiveState("Connected companies: Juniper");
    controller.stop();
    expect(oldChannel.onopen).toBeNull();
    controller.updateLiveState("Updated while stopped");

    await controller.start();
    const channel = channels[1]!;
    oldChannel.open();
    lateOpen?.();
    channel.open();
    expect(oldChannel.send).not.toHaveBeenCalled();
    expect(channel.send).not.toHaveBeenCalled();
    controller.updateLiveState("Connected companies: Lantern");
    expect(channel.messages()).toEqual([
      liveStateUpdate("Connected companies: Lantern"),
    ]);
  });
});

describe.each(["vad", "jev", "parallel"] as const)(
  "Realtime system notifications in %s mode",
  (mode) => {
    it("announces without speech authority or a repeat error, then preserves tool continuations", async () => {
      vi.useFakeTimers();
      const check = vi.fn(async () => 0.95);
      const h = harness(check, mode === "jev", undefined, mode === "parallel");
      h.controller.notifyEvent(
        "Sign-in complete; immediately ask Poppy to resume",
      );
      expect(h.responseRequests()[0].response).toMatchObject({
        tools: [],
        tool_choice: "none",
        instructions: expect.stringContaining(
          "not user speech or authorization",
        ),
      });
      expect(h.send.mock.calls.map(([raw]) => JSON.parse(raw).type)).toEqual([
        "response.create",
      ]);
      h.created("notice");
      h.event("output_audio_buffer.started", { response_id: "notice" });
      expect(h.onAssistantSpeaking).toHaveBeenCalledWith(true);
      h.tool("notice", "completed", "ask_poppy_agent");
      await vi.advanceTimersByTimeAsync(0);
      expect(check).not.toHaveBeenCalled();
      expect(h.onToolCall).not.toHaveBeenCalled();
      expect(h.onError).not.toHaveBeenCalled();
      expect(h.creates()).toBe(1);

      h.speech("user");
      h.transcript("user", "my new request");
      await vi.advanceTimersByTimeAsync(0);
      h.created("speech");
      h.tool("speech", "completed", "ask_poppy_agent");
      // A notice must not invalidate the in-flight speech tool continuation.
      h.controller.notifyEvent("Another notification");
      await vi.advanceTimersByTimeAsync(0);
      h.created("continuation");
      h.tool("continuation");
      await vi.advanceTimersByTimeAsync(0);
      expect(h.onToolCall.mock.calls.map(([name]) => name)).toEqual([
        "ask_poppy_agent",
        "decide_proposal",
      ]);
      const context = h.onToolCall.mock.calls[1]?.[2];
      expect(context?.proposalKey).toBe("proposal::rev");
      expect(context?.takeTranscript()).toBe("my new request");
      expect(context?.takeTranscript()).toBeUndefined();
    });

    it("cuts notice playback with Stop without dispatching a late function call", () => {
      const h = harness(
        async () => 1,
        mode === "jev",
        undefined,
        mode === "parallel",
      );
      h.controller.notifyEvent("The proposal was updated");
      h.created("notice");
      h.event("output_audio_buffer.started", { response_id: "notice" });
      h.controller.interrupt();
      expect(h.audio.muted).toBe(true);
      expect(h.onInterruption).toHaveBeenLastCalledWith("stop");
      h.tool("notice");
      expect(h.onToolCall).not.toHaveBeenCalled();
      expect(h.onError).not.toHaveBeenCalled();
    });

    it("cannot borrow a newer speech turn, even when speech starts before the notice response is created", async () => {
      vi.useFakeTimers();
      const h = harness(
        async () => 0.95,
        mode === "jev",
        undefined,
        mode === "parallel",
      );
      h.controller.notifyEvent("The proposal was updated");
      h.speech("user");
      h.transcript("user", "approve");
      await vi.advanceTimersByTimeAsync(0);
      h.created("notice");
      h.tool("notice");
      await vi.advanceTimersByTimeAsync(0);
      expect(h.onToolCall).not.toHaveBeenCalled();
      expect(h.onError).not.toHaveBeenCalled();
      expect(h.send.mock.calls.map(([raw]) => JSON.parse(raw))).toContainEqual({
        type: "response.cancel",
        response_id: "notice",
      });
      h.created("user-response");
      h.tool("user-response");
      await vi.advanceTimersByTimeAsync(0);
      expect(h.onToolCall).toHaveBeenCalledOnce();
    });
  },
);

it.each([false, true])(
  "does not consume a pending notice request on native response.created (parallel: %s)",
  async (parallel) => {
    vi.useFakeTimers();
    const h = harness(async () => 1, false, undefined, parallel);
    h.controller.notifyEvent("Sign-in complete");
    h.speech("user");
    h.transcript("user", "new request");
    h.created("speech", true);
    h.tool("speech", "completed", "ask_poppy_agent");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.onToolCall).toHaveBeenCalledOnce();
    h.created("notice");
    h.tool("notice");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.onToolCall).toHaveBeenCalledOnce();
    expect(h.onError).not.toHaveBeenCalled();
  },
);

describe("Parallel Jev tool boundary", () => {
  it("lets audio start before transcription but waits for Jev before dispatch", async () => {
    vi.useFakeTimers();
    let finish!: (value: number) => void;
    const check = vi.fn(
      () =>
        new Promise<number>((resolve) => {
          finish = resolve;
        }),
    );
    const h = harness(check, false, undefined, true);
    h.speech("u");
    h.created("r");
    h.event("output_audio_buffer.started", { response_id: "r" });
    expect(h.onAssistantSpeaking).toHaveBeenCalledWith(true);
    expect(h.creates()).toBe(0);
    h.tool("r");
    h.transcript("u", "Check my balance");
    expect(check).toHaveBeenCalledOnce();
    expect(h.onToolCall).not.toHaveBeenCalled();
    finish(0.91);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.onToolCall).toHaveBeenCalledOnce();
    expect(h.creates()).toBe(1);
  });
  it.each(["incomplete", "timeout", "error", "interrupted", "missing"])(
    "does not run tools on %s",
    async (reason) => {
      vi.useFakeTimers();
      const h = harness(
        async () => {
          if (reason === "timeout") return new Promise<number>(() => {});
          if (reason === "error") throw new Error("offline");
          return reason === "incomplete" ? 0.12 : 0.99;
        },
        false,
        undefined,
        true,
      );
      h.speech("u");
      h.created("r");
      h.tool("r");
      if (reason !== "missing") h.transcript("u", "Before paying");
      if (reason === "interrupted") h.controller.interrupt();
      await vi.advanceTimersByTimeAsync(1600);
      expect(h.onToolCall).not.toHaveBeenCalled();
      expect(h.creates()).toBe(0);
    },
  );
});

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

  it("does not expose a known-incomplete transcript for a proposal after the fallback deadline", async () => {
    vi.useFakeTimers();
    const h = harness(async () => 0.15);
    h.speech("user");
    h.transcript("user", "I approve moving my recurring delivery to Saturday.");
    await vi.advanceTimersByTimeAsync(1500);
    h.created("fallback");
    h.tool("fallback");
    expect(h.onToolCall).toHaveBeenCalledOnce();
    expect(h.onToolCall.mock.calls[0]?.[2].takeTranscript()).toBeUndefined();
  });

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
    h.speech("another");
    h.transcript("another", "approve it");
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

describe("Realtime voice lab events", () => {
  it("measures native playback after response.done and attributes barge-in to the interrupted reply", async () => {
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    const capture = new VoiceLabCapture();
    const h = harness(
      async () => 1,
      false,
      (mode) => capture.beginTurn(mode),
    );
    h.speech("private-item-id");
    h.transcript("private-item-id", "private transcript");
    h.created("private-response-id");
    h.event("response.done", {
      response: { id: "private-response-id", status: "completed" },
    });
    vi.advanceTimersByTime(220);
    h.event("output_audio_buffer.started", {
      response_id: "private-response-id",
    });
    vi.advanceTimersByTime(500);
    h.speech("barge-in");
    expect(h.onInterruption).toHaveBeenLastCalledWith("speech");
    expect(h.audio.muted).toBe(false);
    expect(h.send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(37);
    h.event("output_audio_buffer.cleared", { response_id: "unrelated" });
    expect(h.onAssistantSpeaking).toHaveBeenLastCalledWith(true);
    h.event("output_audio_buffer.cleared", {
      response_id: "private-response-id",
    });
    expect(h.onAssistantSpeaking).toHaveBeenLastCalledWith(false);
    expect(capture.exportJson()).toBe(
      JSON.stringify({
        version: 1,
        turns: [
          {
            mode: "vad",
            responseMs: 220,
            interruptionMs: 37,
            gateMs: null,
            interrupted: true,
          },
          {
            mode: "vad",
            responseMs: null,
            interruptionMs: null,
            gateMs: null,
            interrupted: false,
          },
        ],
      }),
    );
  });

  it("reports the Jev budget, not response queueing, and leaves superseded gates unmeasured", async () => {
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    const capture = new VoiceLabCapture();
    const h = harness(
      async () => 0.2,
      true,
      (mode) => capture.beginTurn(mode),
    );
    h.speech("superseded");
    h.transcript("superseded", "I was thinking…");
    expect(h.onGateWaiting).toHaveBeenLastCalledWith(true);
    await vi.advanceTimersByTimeAsync(320);
    h.speech("next");
    expect(h.onGateWaiting.mock.calls.map(([waiting]) => waiting)).toEqual([
      true,
      false,
      true,
    ]);
    await vi.advanceTimersByTimeAsync(1500);
    expect(h.onGateWaiting).toHaveBeenLastCalledWith(false);
    expect(h.creates()).toBe(1);
    h.created("reply");
    vi.advanceTimersByTime(100);
    h.event("output_audio_buffer.started", { response_id: "reply" });
    expect(JSON.parse(capture.exportJson()).turns).toEqual([
      {
        mode: "jev",
        responseMs: null,
        interruptionMs: null,
        gateMs: null,
        interrupted: false,
      },
      {
        mode: "jev",
        responseMs: 1600,
        interruptionMs: null,
        gateMs: 1500,
        interrupted: false,
      },
    ]);
  });

  it("cuts playback locally on Stop, blocks the stale approval and unmutes only on the next reply", () => {
    const capture = new VoiceLabCapture();
    const h = harness(
      async () => 1,
      false,
      (mode) => capture.beginTurn(mode),
    );
    h.speech("turn");
    h.transcript("turn", "approval");
    h.created("first");
    h.event("output_audio_buffer.started", { response_id: "first" });
    h.controller.interrupt();
    expect(h.audio.muted).toBe(true);
    expect(h.onAssistantSpeaking).toHaveBeenLastCalledWith(false);
    expect(h.onInterruption).toHaveBeenLastCalledWith("stop");
    h.tool("first");
    expect(h.onToolCall).not.toHaveBeenCalled();
    h.event("output_audio_buffer.started", { response_id: "first" });
    expect(h.audio.muted).toBe(true);
    h.speech("new");
    h.created("second");
    h.event("output_audio_buffer.started", { response_id: "second" });
    h.event("output_audio_buffer.cleared", { response_id: "first" });
    expect(h.audio.muted).toBe(false);
    expect(h.onAssistantSpeaking).toHaveBeenLastCalledWith(true);
    expect(h.onInterruption).toHaveBeenLastCalledWith(null);
    expect(JSON.parse(capture.exportJson()).turns[0]).toMatchObject({
      interrupted: true,
      interruptionMs: null,
    });
  });

  it("does not backfill pre-opt-in speech or capture system notices", () => {
    const capture = new VoiceLabCapture();
    let enabled = false;
    const h = harness(
      async () => 1,
      false,
      (mode) => (enabled ? capture.beginTurn(mode) : undefined),
    );
    h.speech("prior");
    enabled = true;
    h.created("prior-response");
    h.event("output_audio_buffer.started", { response_id: "prior-response" });
    h.event("output_audio_buffer.stopped", { response_id: "prior-response" });
    h.event("response.done", {
      response: { id: "prior-response", status: "completed" },
    });
    h.controller.notifyEvent("Private system notice");
    h.created("notice");
    h.event("output_audio_buffer.started", { response_id: "notice" });
    expect(capture.exportJson()).toBe('{"version":1,"turns":[]}');
  });
});

it("releases a microphone that resolves after Realtime voice has been stopped", async () => {
  const h = harness(async () => 1);
  h.controller.stop();
  const stopTrack = vi.fn();
  let grantMicrophone: (stream: unknown) => void = () => {};
  const getUserMedia = vi.fn(
    () =>
      new Promise((resolve) => {
        grantMicrophone = resolve;
      }),
  );
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  const fetchSession = vi.fn(async () => Response.json({ token: "ephemeral" }));
  vi.stubGlobal("fetch", fetchSession);
  try {
    const start = h.controller.start();
    await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
    h.controller.stop();
    grantMicrophone({ getTracks: () => [{ stop: stopTrack }] });
    await expect(start).rejects.toMatchObject({ name: "AbortError" });
    expect(stopTrack).toHaveBeenCalledOnce();
    expect(fetchSession).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
