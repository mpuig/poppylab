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
  const onTransportFailure = vi.fn();
  const onUserTranscript = vi.fn();
  const onAssistantTranscript = vi.fn();
  const onAssistantPartialCleared = vi.fn();
  const onGateWaiting = vi.fn();
  const onInterruption = vi.fn();
  const onAssistantSpeaking = vi.fn();
  const onUserSpeaking = vi.fn();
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
    onUserSpeaking,
    onUserPartialTranscript: vi.fn(),
    onUserTranscript,
    onAssistantDelta: vi.fn(),
    onAssistantTranscript,
    onAssistantPartialCleared,
    onError,
    onTransportFailure,
    onToolCall,
  });
  return {
    controller,
    onError,
    onTransportFailure,
    onUserTranscript,
    onAssistantTranscript,
    onAssistantPartialCleared,
    onToolCall,
    onGateWaiting,
    onInterruption,
    onAssistantSpeaking,
    onUserSpeaking,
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
  const audio = { muted: true, pause: vi.fn(), srcObject: null };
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
    raw: (s: string) => wire.handleEvent(s),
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

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("attributes late cancellation and clear without revoking the new playback owner", async () => {
  vi.useFakeTimers();
  const capture = new VoiceLabCapture();
  const h = harness(
    async () => 1,
    false,
    (m) => capture.beginTurn(m),
  );
  h.speech("a");
  h.created("r1", true);
  h.event("output_audio_buffer.started", { response_id: "r1" });
  h.speech("b");
  h.created("r2", true);
  h.event("output_audio_buffer.started", { response_id: "r2" });
  await vi.advanceTimersByTimeAsync(50);
  h.event("response.done", { response: { id: "r1", status: "cancelled" } });
  h.event("output_audio_buffer.cleared", { response_id: "r1" });
  const [a, b] = JSON.parse(capture.exportJson()).turns;
  expect(a).toMatchObject({
    cancelled: true,
    interruptionMs: 50,
    interruptionSource: "speech",
  });
  expect(b.cancelled).toBeUndefined();
  expect(h.audio.muted).toBe(false);
  expect(h.onAssistantSpeaking).toHaveBeenLastCalledWith(true);
});

it("forgets pending measurement acknowledgements immediately on opt-out", () => {
  const capture = new VoiceLabCapture();
  const h = harness(
    async () => 1,
    false,
    (m) => capture.beginTurn(m),
  );
  h.speech("a");
  h.created("r", true);
  h.event("output_audio_buffer.started", { response_id: "r" });
  h.controller.interrupt();
  h.controller.discardMeasurements();
  const before = capture.exportJson();
  h.event("response.done", { response: { id: "r", status: "cancelled" } });
  h.event("output_audio_buffer.cleared", { response_id: "r" });
  expect(capture.exportJson()).toBe(before);
});

it("does not carry an incomplete response into the next notification", () => {
  const h = harness(async () => 1, false);
  h.speech("a");
  h.created("a", true);
  h.event("response.output_audio_transcript.delta", {
    response_id: "a",
    delta: "old",
  });
  h.event("response.done", { response: { id: "a", status: "cancelled" } });
  expect(h.onAssistantPartialCleared).toHaveBeenCalledOnce();
  h.controller.notifyEvent("notice");
  h.created("b");
  h.event("response.output_audio_transcript.delta", {
    response_id: "b",
    delta: "new",
  });
  h.event("response.output_audio_transcript.done", { response_id: "b" });
  expect(h.onAssistantTranscript).toHaveBeenCalledWith("new");
});

it("distinguishes conflicting final transcripts from timeouts and still blocks tools", async () => {
  vi.useFakeTimers();
  const capture = new VoiceLabCapture();
  const h = harness(
    async () => 1,
    false,
    (m) => capture.beginTurn(m),
    true,
  );
  h.speech("a");
  h.transcript("a", "first");
  h.transcript("a", "different");
  h.created("r", true);
  h.tool("r");
  await vi.advanceTimersByTimeAsync(1);
  expect(JSON.parse(capture.exportJson()).turns[0]).toMatchObject({
    verdict: "conflict",
    gateMs: 0,
    toolsBlocked: true,
  });
  expect(h.onToolCall).not.toHaveBeenCalled();
});

it("handles malformed error IDs without retiring the pending notification", () => {
  vi.useFakeTimers();
  const h = harness(async () => 1, false);
  h.controller.notifyEvent("first");
  h.event("error", { error: { event_id: 12, message: {} } });
  expect(h.onError).not.toHaveBeenCalled();
  h.controller.notifyEvent("second");
  expect(h.creates()).toBe(1);
});

class SimulatedDataChannel {
  readyState = "connecting";
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  send = vi.fn<(wire: string) => void>();

  open() {
    this.readyState = "open";
    this.onopen?.();
  }

  close = vi.fn(() => {
    this.readyState = "closed";
    this.onclose?.();
  });

  messages() {
    return this.send.mock.calls.map(([raw]) => JSON.parse(raw));
  }

  event(type: string, fields = {}) {
    this.onmessage?.({ data: JSON.stringify({ type, ...fields }) });
  }
}

function startupHarness() {
  const channels: SimulatedDataChannel[] = [];
  const peers: SimulatedPeer[] = [];
  const setRemoteDescription = vi.fn<() => Promise<void>>().mockResolvedValue();
  class SimulatedPeer {
    connectionState = "new";
    onconnectionstatechange: (() => void) | null = null;
    ontrack: ((event: { streams: unknown[] }) => void) | null = null;
    addTrack = vi.fn();
    constructor() {
      peers.push(this);
    }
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
  }
  const tracks: { enabled: boolean; stop: ReturnType<typeof vi.fn> }[] = [];
  const audio = {
    srcObject: null,
    pause: vi.fn(),
    play: vi.fn().mockResolvedValue(undefined),
  };
  const closeAudioContext = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("RTCPeerConnection", SimulatedPeer);
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: async () => {
        const track = { enabled: true, stop: vi.fn() };
        tracks.push(track);
        return { getTracks: () => [track], getAudioTracks: () => [track] };
      },
    },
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
      close = closeAudioContext;
    },
  );
  vi.stubGlobal("document", { createElement: () => audio });
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal("fetch", async (url: string) =>
    url === "/api/realtime/session"
      ? Response.json({ token: "ephemeral", instructions: "base" })
      : new Response("answer"),
  );
  return {
    ...controllerHarness(async () => 1, false),
    channels,
    peers,
    tracks,
    audio,
    closeAudioContext,
    setRemoteDescription,
  };
}

async function startWithOpenChannel(h: ReturnType<typeof startupHarness>) {
  const index = h.channels.length;
  const start = h.controller.start();
  await vi.waitFor(() =>
    expect(h.channels[index]?.onopen).toBeTypeOf("function"),
  );
  h.channels[index]!.open();
  await start;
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
  it("sends only the latest summary when the channel opens after startup", async () => {
    const { controller, channels } = startupHarness();
    const start = controller.start();
    await vi.waitFor(() => expect(channels[0]?.onopen).toBeTypeOf("function"));
    const channel = channels[0]!;
    controller.updateLiveState("Connected companies: Juniper");
    controller.updateLiveState("Connected companies: Juniper, Lantern");
    expect(channel.send).not.toHaveBeenCalled();
    channel.open();
    await start;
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
    const start = controller.start();
    await vi.waitFor(() => expect(channels[0]?.onopen).toBeTypeOf("function"));
    const channel = channels[0]!;
    controller.updateLiveState("Connected companies: Juniper");
    controller.updateLiveState("");
    channel.open();
    await start;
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
    const canceled = controller.start().catch((error: unknown) => error);
    await vi.waitFor(() => expect(channels[0]?.onopen).toBeTypeOf("function"));
    const oldChannel = channels[0]!;
    const lateOpen = oldChannel.onopen;
    controller.updateLiveState("Connected companies: Juniper");
    controller.stop();
    expect(oldChannel.onopen).toBeNull();
    controller.updateLiveState("Updated while stopped");

    const start = controller.start();
    await expect(canceled).resolves.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(channels[1]?.onopen).toBeTypeOf("function"));
    const channel = channels[1]!;
    oldChannel.open();
    lateOpen?.();
    channel.open();
    await start;
    expect(oldChannel.send).not.toHaveBeenCalled();
    expect(channel.send).not.toHaveBeenCalled();
    controller.updateLiveState("Connected companies: Lantern");
    expect(channel.messages()).toEqual([
      liveStateUpdate("Connected companies: Lantern"),
    ]);
  });
});

describe("Realtime transport boundaries", () => {
  it.each([
    ["startup", "peer"],
    ["startup", "channel"],
    ["running", "peer"],
    ["running", "channel"],
  ])("cleans up and restarts after %s %s failure", async (phase, transport) => {
    const h = startupHarness();
    let finishStartup!: () => void;
    if (phase === "startup") {
      h.setRemoteDescription.mockReturnValueOnce(
        new Promise<void>((resolve) => {
          finishStartup = resolve;
        }),
      );
    }
    const start = h.controller.start().catch((error: unknown) => error);
    if (phase === "startup") {
      await vi.waitFor(() =>
        expect(h.setRemoteDescription).toHaveBeenCalledOnce(),
      );
    } else {
      await vi.waitFor(() =>
        expect(h.channels[0]?.onopen).toBeTypeOf("function"),
      );
      h.channels[0]!.open();
      await expect(start).resolves.toBeUndefined();
    }
    const peer = h.peers[0]!;
    const channel = h.channels[0]!;
    const lateClose = channel.onclose;
    const latePeerChange = peer.onconnectionstatechange;
    if (transport === "peer") {
      peer.connectionState = "failed";
      peer.onconnectionstatechange?.();
    } else {
      channel.readyState = "closed";
      channel.onclose?.();
    }
    expect(h.onTransportFailure).toHaveBeenCalledExactlyOnceWith(
      transport === "peer"
        ? "Realtime WebRTC connection failed."
        : "Realtime DataChannel closed unexpectedly.",
    );
    expect(h.tracks[0]?.stop).toHaveBeenCalledOnce();
    expect(h.closeAudioContext).toHaveBeenCalledOnce();
    expect(h.audio.pause).toHaveBeenCalledOnce();
    expect(peer.close).toHaveBeenCalledOnce();
    expect(peer.onconnectionstatechange).toBeNull();
    expect(channel.onclose).toBeNull();

    await startWithOpenChannel(h);
    peer.connectionState = "failed";
    latePeerChange?.();
    lateClose?.();
    if (phase === "startup") {
      finishStartup();
      await expect(start).resolves.toMatchObject({ name: "AbortError" });
    }
    expect(h.onTransportFailure).toHaveBeenCalledOnce();
    expect(h.tracks[1]?.stop).not.toHaveBeenCalled();
    h.controller.stop();
    h.controller.stop();
    expect(h.tracks[1]?.stop).toHaveBeenCalledOnce();
  });

  it("cleans up a rejected SDP answer and permits retry", async () => {
    const h = startupHarness();
    h.setRemoteDescription.mockRejectedValueOnce(new Error("Invalid answer"));
    await expect(h.controller.start()).rejects.toThrow("Invalid answer");
    expect(h.tracks[0]?.stop).toHaveBeenCalledOnce();
    expect(h.peers[0]?.close).toHaveBeenCalledOnce();
    expect(h.channels[0]?.close).toHaveBeenCalledOnce();
    expect(h.closeAudioContext).toHaveBeenCalledOnce();
    await startWithOpenChannel(h);
    expect(h.tracks[1]?.stop).not.toHaveBeenCalled();
    h.controller.stop();
  });

  it("isolates old transcripts, audio and tool continuations when a conversation gets a fresh transport", async () => {
    const h = startupHarness();
    let finishTool!: (output: Record<string, unknown>) => void;
    h.onToolCall.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishTool = resolve;
        }),
    );
    await startWithOpenChannel(h);
    const old = h.channels[0]!;
    const lateMessage = old.onmessage!;
    const lateTrack = h.peers[0]?.ontrack;
    old.event("input_audio_buffer.speech_started", { item_id: "old" });
    old.event("input_audio_buffer.speech_stopped", { item_id: "old" });
    old.event("response.created", { response: { id: "reply" } });
    old.event("output_audio_buffer.started", { response_id: "reply" });
    old.event("response.done", {
      response: {
        id: "reply",
        status: "completed",
        output: ["first", "second"].map((call_id) => ({
          type: "function_call",
          name: "ask_poppy_agent",
          call_id,
        })),
      },
    });
    expect(h.onToolCall).toHaveBeenCalledOnce();
    h.controller.stop();
    expect(h.onAssistantSpeaking).toHaveBeenLastCalledWith(false);
    expect(h.onToolCall.mock.calls[0]?.[2].current()).toBe(false);
    expect(h.audio.pause).toHaveBeenCalledOnce();
    h.controller.setMuted(true);
    await startWithOpenChannel(h);
    expect(h.tracks[1]?.enabled).toBe(false);
    const current = h.channels[1]!;
    for (const event of [
      {
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "old",
        transcript: "old user words",
      },
      { type: "response.created", response: { id: "late-reply" } },
      { type: "output_audio_buffer.started", response_id: "late-reply" },
      {
        type: "response.output_audio_transcript.done",
        response_id: "late-reply",
        transcript: "old assistant words",
      },
    ])
      lateMessage({ data: JSON.stringify(event) });
    lateTrack?.({ streams: [{}] });
    current.event("conversation.item.input_audio_transcription.completed", {
      item_id: "old",
      transcript: "unmatched old user words",
    });
    current.event("response.output_audio_transcript.done", {
      response_id: "late-reply",
      transcript: "unmatched old assistant words",
    });
    finishTool({ ok: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(h.onToolCall).toHaveBeenCalledOnce();
    expect(h.onUserTranscript).not.toHaveBeenCalled();
    expect(h.onAssistantTranscript).not.toHaveBeenCalled();
    expect(h.onAssistantSpeaking).toHaveBeenLastCalledWith(false);
    expect(h.audio.play).not.toHaveBeenCalled();
    expect(h.audio.srcObject).toBeNull();
    expect(old.messages()).toEqual([]);
    expect(current.messages()).toEqual([]);
    current.event("input_audio_buffer.speech_started", { item_id: "new" });
    current.event("input_audio_buffer.speech_started", { item_id: "newer" });
    current.event("conversation.item.input_audio_transcription.completed", {
      item_id: "new",
      transcript: "new user words",
    });
    expect(h.onUserTranscript).toHaveBeenCalledExactlyOnceWith(
      "new user words",
    );
    // Native playback for this reply may start only after the latest speech stops.
    current.event("input_audio_buffer.speech_stopped", { item_id: "newer" });
    current.event("response.created", { response: { id: "new-reply" } });
    current.event("response.output_audio_transcript.done", {
      response_id: "late-reply",
      transcript: "unmatched old assistant words",
    });
    current.event("response.output_audio_transcript.done", {
      response_id: "new-reply",
      transcript: "new assistant words",
    });
    expect(h.onAssistantTranscript).toHaveBeenCalledExactlyOnceWith(
      "new assistant words",
    );
    h.controller.stop();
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

it.each([false, true])(
  "does not transfer speech or audio ownership to a stale event (parallel %s)",
  (parallel) => {
    const h = harness(async () => 1, false, undefined, parallel);
    h.speech("old");
    h.created("previous", true);
    h.event("input_audio_buffer.speech_started", { item_id: "current" });
    h.event("output_audio_buffer.started", { response_id: "previous" });
    h.event("input_audio_buffer.speech_stopped", { item_id: "old" });
    expect(h.audio.muted).toBe(true);
    expect(h.onAssistantSpeaking).not.toHaveBeenCalledWith(true);
    expect(h.onUserSpeaking).toHaveBeenLastCalledWith(true);
    h.controller.stop();
  },
);

it("ignores malformed frames without dispatching tools", () => {
  const h = harness(async () => 1, false);
  h.raw("null");
  h.speech("speech");
  h.created("reply", true);
  h.event("response.done", {
    response: { id: "reply", status: "completed", output: [null] },
  });
  expect(h.onToolCall).not.toHaveBeenCalled();
  h.controller.stop();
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
    expect(h.audio.muted).toBe(true);
    expect(h.send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(37);
    h.event("output_audio_buffer.cleared", { response_id: "unrelated" });
    expect(h.onAssistantSpeaking).toHaveBeenLastCalledWith(false);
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
            interruptionSource: "speech",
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
        checkMs: 0,
        verdict: "hold",
      },
      {
        mode: "jev",
        responseMs: 1600,
        interruptionMs: null,
        gateMs: 1500,
        interrupted: false,
        verdict: "no_transcript",
      },
    ]);
  });

  it("cuts playback locally on Stop, blocks the stale approval and unmutes only on the next reply", () => {
    vi.useFakeTimers();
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
    vi.advanceTimersByTime(40);
    h.event("output_audio_buffer.cleared", { response_id: "first" });
    expect(h.audio.muted).toBe(false);
    expect(h.onAssistantSpeaking).toHaveBeenLastCalledWith(true);
    expect(h.onInterruption).toHaveBeenLastCalledWith(null);
    expect(JSON.parse(capture.exportJson()).turns[0]).toMatchObject({
      interrupted: true,
      interruptionSource: "stop",
      interruptionMs: 40,
    });
  });

  it("records the first transcript and a confirmed cancellation on the original turn only", () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const capture = new VoiceLabCapture();
    const h = harness(
      async () => 1,
      false,
      (mode) => capture.beginTurn(mode),
    );
    h.speech("a");
    h.created("reply");
    const delta = (id: string) =>
      h.event("response.output_audio_transcript.delta", {
        response_id: id,
        delta: "private",
      });
    delta("unbound");
    vi.advanceTimersByTime(123);
    delta("reply");
    vi.advanceTimersByTime(99);
    delta("reply");
    h.speech("b");
    h.tool("reply", "cancelled");
    const json = capture.exportJson();
    const [a, b] = JSON.parse(json).turns;
    expect(a).toMatchObject({
      firstTextMs: 123,
      cancelled: true,
      interrupted: false,
    });
    expect(b.cancelled).toBeUndefined();
    expect(json).not.toContain("private");
  });

  it.each(["timeout", "unavailable", "hold", "complete"])(
    "separates parallel gate and tool outcomes: %s",
    async (result) => {
      vi.useFakeTimers({
        toFake: ["performance", "setTimeout", "clearTimeout"],
      });
      const capture = new VoiceLabCapture();
      const h = harness(
        async () => {
          if (result === "timeout") return new Promise<number>(() => {});
          if (result === "unavailable") throw new Error("private");
          return result === "complete" ? 0.9 : 0.1;
        },
        false,
        (mode) => capture.beginTurn(mode),
        true,
      );
      h.speech("a");
      h.created("r");
      h.transcript("a", "private");
      h.tool("r");
      await vi.advanceTimersByTimeAsync(1600);
      const [turn] = JSON.parse(capture.exportJson()).turns;
      expect(turn.verdict).toBe(result);
      expect(turn.toolsBlocked).toBe(result === "complete" ? undefined : true);
      expect(h.onToolCall).toHaveBeenCalledTimes(result === "complete" ? 1 : 0);
      expect(capture.exportJson()).not.toContain("private");
    },
  );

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

it("starts and cancels voice without native AbortSignal.any", async () => {
  const any = vi.spyOn(AbortSignal, "any").mockImplementation(() => {
    throw Error("unsupported");
  });
  const h = startupHarness();
  try {
    await startWithOpenChannel(h);
    h.controller.stop();
    expect(h.tracks[0]?.stop).toHaveBeenCalledOnce();
  } finally {
    any.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("cancels startup and releases the microphone even if the SDP fetch ignores abort", async () => {
  const h = startupHarness();
  const stalled = vi.fn(() => new Promise<Response>(() => {}));
  vi.stubGlobal("fetch", (url: string) =>
    url === "/api/realtime/session"
      ? Promise.resolve(Response.json({ token: "fixture" }))
      : stalled(),
  );
  const result = h.controller.start().catch((error: unknown) => error);
  await vi.waitFor(() => expect(stalled).toHaveBeenCalledOnce());
  h.controller.stop();
  expect(await result).toMatchObject({ name: "AbortError" });
  expect(h.tracks[0]?.stop).toHaveBeenCalledOnce();
  expect(h.peers[0]?.close).toHaveBeenCalledOnce();
}, 500);

it("times out across the whole startup and stops a late microphone stream", async () => {
  const h = startupHarness();
  const deadline = new AbortController();
  const timeout = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValue(deadline.signal);
  const lateTrack = { enabled: true, stop: vi.fn() };
  let resolveStream!: (stream: { getTracks(): (typeof lateTrack)[] }) => void;
  const getUserMedia = vi.fn(
    () =>
      new Promise((resolve: typeof resolveStream) => {
        resolveStream = resolve;
      }),
  );
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  const result = h.controller.start().catch((error: unknown) => error);
  await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
  expect(timeout).toHaveBeenCalledExactlyOnceWith(20_000);
  deadline.abort(new DOMException("Startup limit reached", "TimeoutError"));
  expect(await result).toMatchObject({ name: "TimeoutError" });
  resolveStream({ getTracks: () => [lateTrack] });
  await vi.waitFor(() => expect(lateTrack.stop).toHaveBeenCalledOnce());
  expect(h.peers).toHaveLength(0);
  await expect(h.controller.start()).rejects.toMatchObject({
    name: "TimeoutError",
  });
});

it("times out a negotiated peer whose data channel never opens and ignores its late events", async () => {
  vi.useFakeTimers();
  const h = startupHarness();
  const deadline = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
  const result = h.controller.start().catch((error: unknown) => error);
  await vi.waitFor(() => expect(h.channels[0]?.onopen).toBeTypeOf("function"));
  const channel = h.channels[0]!;
  const lateOpen = channel.onopen!;
  const lateMessage = channel.onmessage!;
  const lateTrack = h.peers[0]!.ontrack!;
  expect(h.setRemoteDescription).toHaveBeenCalledOnce();
  h.controller.updateLiveState("Pending old state");
  deadline.abort(new DOMException("Deadline expired", "TimeoutError"));
  await expect(result).resolves.toMatchObject({ name: "TimeoutError" });
  expect(h.onTransportFailure).toHaveBeenCalledExactlyOnceWith(
    "Realtime WebRTC did not become ready in time.",
  );
  expect(h.tracks[0]?.stop).toHaveBeenCalledOnce();
  expect(h.peers[0]?.close).toHaveBeenCalledOnce();
  expect(channel.close).toHaveBeenCalledOnce();
  expect(h.closeAudioContext).toHaveBeenCalledOnce();

  await startWithOpenChannel(h);
  lateOpen();
  lateTrack({ streams: [{}] });
  lateMessage({
    data: JSON.stringify({ type: "error", error: { message: "Old channel" } }),
  });
  expect(channel.send).not.toHaveBeenCalled();
  expect(h.channels[1]?.send).not.toHaveBeenCalled();
  expect(h.onError).not.toHaveBeenCalled();
  expect(h.audio.play).not.toHaveBeenCalled();
  h.controller.stop();
});

describe("Realtime response.create acknowledgement", () => {
  const ackBudget = 5000;

  it("does not let an expired response mute audio already playing for a newer turn", async () => {
    vi.useFakeTimers();
    const h = harness(async () => 1);
    h.speech("one");
    h.transcript("one", "First request");
    await vi.advanceTimersByTimeAsync(ackBudget + 1);
    h.speech("two");
    h.transcript("two", "Next request");
    await vi.advanceTimersByTimeAsync(0);
    const [expired, current] = h.responseRequests();
    h.event("response.created", {
      response: { id: "new", metadata: current.response.metadata },
    });
    h.event("output_audio_buffer.started", { response_id: "new" });
    expect(h.audio.muted).toBe(false);
    h.event("response.created", {
      response: { id: "old", metadata: expired.response.metadata },
    });
    h.event("output_audio_buffer.started", { response_id: "old" });
    h.event("output_audio_buffer.stopped", { response_id: "old" });
    expect(h.audio.muted).toBe(false);
    h.event("output_audio_buffer.stopped", { response_id: "new" });
    expect(h.audio.muted).toBe(true);
    h.controller.stop();
  });

  it("never retries a lost Jev response, releases a newer ready turn, and isolates late output", async () => {
    vi.useFakeTimers();
    const h = harness(async () => 1);
    h.speech("first");
    h.transcript("first", "Approve that");
    await vi.advanceTimersByTimeAsync(0);
    const [expired] = h.responseRequests();
    h.speech("second");
    h.transcript("second", "Show my balance instead");
    await vi.advanceTimersByTimeAsync(ackBudget - 1);
    expect(h.creates()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.creates()).toBe(2);
    const current = h.responseRequests()[1];
    h.event("response.created", {
      response: { id: "current", metadata: current.response.metadata },
    });
    h.event("response.created", {
      response: { id: "expired", metadata: expired.response.metadata },
    });
    h.event("error", {
      error: { event_id: expired.event_id, message: "Late rejection" },
    });
    h.event("output_audio_buffer.started", { response_id: "expired" });
    h.event("response.output_audio_transcript.done", {
      response_id: "expired",
      transcript: "Old reply",
    });
    h.tool("expired");
    expect(h.audio.muted).toBe(true);
    expect(h.onAssistantTranscript).not.toHaveBeenCalled();
    expect(h.onAssistantSpeaking).not.toHaveBeenCalledWith(true);
    expect(h.onToolCall).not.toHaveBeenCalled();
    expect(h.send.mock.calls.map(([raw]) => JSON.parse(raw))).toContainEqual({
      type: "response.cancel",
      response_id: "expired",
    });
    h.event("output_audio_buffer.started", { response_id: "current" });
    expect(h.audio.muted).toBe(false);
    h.event("response.output_audio_transcript.done", {
      response_id: "current",
      transcript: "Current reply",
    });
    expect(h.onAssistantTranscript).toHaveBeenCalledExactlyOnceWith(
      "Current reply",
    );
    await vi.advanceTimersByTimeAsync(ackBudget);
    expect(h.creates()).toBe(2);
    expect(h.onError).not.toHaveBeenCalled();
    h.controller.stop();
  });

  it.each([false, true])(
    "expires a manual continuation without repeating its tool or blocking native turns (parallel: %s)",
    async (parallel) => {
      vi.useFakeTimers();
      const h = harness(async () => 1, false, undefined, parallel);
      h.speech("one");
      h.transcript("one", "First request");
      h.created("native-one", true);
      h.tool("native-one");
      await vi.advanceTimersByTimeAsync(0);
      expect(h.creates()).toBe(1);
      await vi.advanceTimersByTimeAsync(ackBudget);
      expect(h.onError).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining("not acknowledged"),
      );
      h.created("late-continuation");
      h.tool("late-continuation");
      expect(h.onToolCall).toHaveBeenCalledOnce();
      expect(h.creates()).toBe(1);
      h.speech("two");
      h.transcript("two", "Next request");
      h.created("native-two", true);
      h.tool("native-two");
      await vi.advanceTimersByTimeAsync(0);
      expect(h.onToolCall).toHaveBeenCalledTimes(2);
      expect(h.creates()).toBe(2);
      h.controller.stop();
      await vi.advanceTimersByTimeAsync(ackBudget);
      expect(h.onError).toHaveBeenCalledOnce();
      expect(h.creates()).toBe(2);
    },
  );

  it("only a matching error retires a pending notification", async () => {
    vi.useFakeTimers();
    const h = harness(async () => 1, false);
    h.controller.notifyEvent("First notice");
    h.event("error", {
      error: { event_id: "other_event", message: "Other error" },
    });
    h.controller.notifyEvent("While the first acknowledgement is pending");
    expect(h.creates()).toBe(1);
    const [request] = h.responseRequests();
    h.event("error", {
      error: { event_id: request.event_id, message: "Rejected" },
    });
    h.controller.notifyEvent("New notice");
    expect(h.creates()).toBe(2);
    const [, next] = h.responseRequests();
    h.event("response.created", {
      response: { id: "notice", metadata: next.response.metadata },
    });
    await vi.advanceTimersByTimeAsync(ackBudget);
    expect(h.onError.mock.calls.flat()).toEqual([
      "OpenAI Realtime: Other error",
      "OpenAI Realtime: Rejected",
    ]);
    h.controller.stop();
  });
});

describe("Sequential Jev response cancellation", () => {
  it.each(["lost", "received"])(
    "releases newer speech safely when the interrupted response's done is %s",
    async (done) => {
      vi.useFakeTimers();
      const h = harness(async () => 1);
      h.speech("first");
      h.transcript("first", "Approve that");
      await vi.advanceTimersByTimeAsync(0);
      h.created("old");
      h.event("output_audio_buffer.started", { response_id: "old" });

      h.speech("next");
      h.transcript("next", "Show my balance");
      await vi.advanceTimersByTimeAsync(0);
      expect(h.creates()).toBe(1);
      expect(h.audio.muted).toBe(true);
      expect(h.send.mock.calls.map(([raw]) => JSON.parse(raw))).toContainEqual({
        type: "response.cancel",
        response_id: "old",
      });
      if (done === "received") {
        h.event("response.done", {
          response: { id: "old", status: "cancelled" },
        });
      } else {
        await vi.advanceTimersByTimeAsync(4999);
        expect(h.creates()).toBe(1);
        await vi.advanceTimersByTimeAsync(1);
      }
      expect(h.creates()).toBe(2);
      h.created("fresh");
      h.event("response.created", {
        response: {
          id: "old",
          metadata: h.responseRequests()[0].response.metadata,
        },
      });
      h.event("output_audio_buffer.started", { response_id: "old" });
      h.event("response.output_audio_transcript.done", {
        response_id: "old",
        transcript: "Old reply",
      });
      h.tool("old");
      expect(h.audio.muted).toBe(true);
      expect(h.onAssistantTranscript).not.toHaveBeenCalled();
      expect(h.onToolCall).not.toHaveBeenCalled();
      h.event("output_audio_buffer.started", { response_id: "fresh" });
      h.event("output_audio_buffer.cleared", { response_id: "old" });
      expect(h.audio.muted).toBe(false);
      await vi.advanceTimersByTimeAsync(5000);
      expect(h.creates()).toBe(2);
      expect(h.onError).not.toHaveBeenCalled();
      h.tool("fresh");
      expect(h.onToolCall).toHaveBeenCalledOnce();
      expect(h.onToolCall.mock.calls[0]?.[2].takeTranscript()).toBe(
        "Show my balance",
      );
      h.controller.stop();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("cleans up the interrupted response watchdog on stop", async () => {
    vi.useFakeTimers();
    const h = harness(async () => 1);
    h.speech("first");
    h.transcript("first", "Approve that");
    await vi.advanceTimersByTimeAsync(0);
    h.created("old");
    h.controller.interrupt();
    expect(vi.getTimerCount()).toBe(1);
    h.controller.stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.creates()).toBe(1);
    expect(h.onError).not.toHaveBeenCalled();
  });
});
