import type { Language } from "../../shared/types.ts";

export type RealtimeToolHandler = (
  name: string,
  args: Record<string, unknown>,
) => Promise<Record<string, unknown>>;

export type RealtimeCallbacks = {
  getOpenAiKey: () => string;
  getLanguage: () => Language;
  getVoice: () => string;
  onLevel: (rms: number) => void;
  onUserSpeaking: (speaking: boolean) => void;
  onAssistantSpeaking: (speaking: boolean) => void;
  onUserPartialTranscript: (text: string) => void;
  onUserTranscript: (text: string) => void;
  onAssistantDelta: (delta: string) => void;
  onAssistantTranscript: (text: string) => void;
  onToolCall: RealtimeToolHandler;
  onError: (message: string) => void;
};

/**
 * Full-duplex native speech-to-speech controller using OpenAI Realtime WebRTC
 * (`gpt-realtime`), with Poppy `/api/v1` wired as real-time function tools.
 */
export class RealtimeWebRtcController {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private stream: MediaStream | null = null;
  private audioEl: HTMLAudioElement | null = null;
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private rafId: number | null = null;
  private running = false;
  private muted = false;
  private baseInstructions = "";
  private lastStateSummary = "";
  private currentUserPartial = "";
  private currentAssistantText = "";
  private callbacks: RealtimeCallbacks;

  constructor(callbacks: RealtimeCallbacks) {
    this.callbacks = callbacks;
  }

  async start(): Promise<void> {
    if (this.running) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone API is not available in this browser.");
    }

    // 1. Mint ephemeral Realtime session token from our BFF
    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    const key = this.callbacks.getOpenAiKey().trim();
    if (key) headers["x-openai-api-key"] = key;

    const tokenRes = await fetch("/api/realtime/session", {
      method: "POST",
      headers,
      body: JSON.stringify({
        language: this.callbacks.getLanguage(),
        voice: this.callbacks.getVoice(),
      }),
    });
    const tokenData = (await tokenRes.json().catch(() => ({}))) as {
      token?: string;
      instructions?: string;
      error?: string;
    };
    if (!tokenRes.ok || !tokenData.token) {
      throw new Error(
        tokenData.error ?? `Realtime session error (${tokenRes.status})`,
      );
    }
    this.baseInstructions = tokenData.instructions ?? "";
    this.lastStateSummary = "";

    // 2. Open microphone with hardware echo cancellation
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });
    this.stream = stream;

    // 3. Setup RMS analyser for live VoiceOrb feedback
    const audioCtx = new AudioContext();
    const source = audioCtx.createMediaStreamSource(stream);
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    this.audioCtx = audioCtx;
    this.analyser = analyser;

    // 4. Create WebRTC PeerConnection & remote audio playback element
    const pc = new RTCPeerConnection();
    this.pc = pc;

    const audioEl = document.createElement("audio");
    audioEl.autoplay = true;
    this.audioEl = audioEl;

    pc.ontrack = (ev) => {
      audioEl.srcObject = ev.streams[0] ?? null;
      void audioEl.play().catch(() => {});
    };

    for (const track of stream.getTracks()) {
      pc.addTrack(track, stream);
    }

    const dc = pc.createDataChannel("oai-events");
    this.dc = dc;
    dc.onmessage = (ev) => {
      if (typeof ev.data === "string") {
        this.handleEvent(ev.data);
      }
    };
    dc.onerror = () => {
      this.callbacks.onError("Realtime DataChannel error.");
    };

    // 5. SDP Offer / Answer exchange with OpenAI Realtime WebRTC
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    const sdpRes = await fetch("https://api.openai.com/v1/realtime/calls", {
      method: "POST",
      headers: {
        authorization: `Bearer ${tokenData.token}`,
        "content-type": "application/sdp",
      },
      body: offer.sdp ?? "",
    });
    if (!sdpRes.ok) {
      const detail = await sdpRes.text().catch(() => "");
      this.stop();
      throw new Error(
        `OpenAI WebRTC handshake failed (${sdpRes.status})${detail ? `: ${detail.slice(0, 160)}` : ""}`,
      );
    }

    const answerSdp = await sdpRes.text();
    await pc.setRemoteDescription({ type: "answer", sdp: answerSdp });

    this.running = true;
    this.startLevelLoop();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.stream) {
      for (const track of this.stream.getAudioTracks()) {
        track.enabled = !muted;
      }
    }
    if (muted) this.callbacks.onLevel(0);
  }

  interrupt(): void {
    this.send({ type: "response.cancel" });
    this.send({ type: "output_audio_buffer.clear" });
    this.callbacks.onAssistantSpeaking(false);
  }

  /**
   * Dynamically updates the Realtime session's `<live_state>` section via
   * `session.update` (inspired by pi's modular prompt sections) so the voice
   * model always knows connected Companies, sign-in state, and pending proposals.
   */
  updateLiveState(summary: string): void {
    if (
      !this.running ||
      !this.dc ||
      this.dc.readyState !== "open" ||
      !this.baseInstructions ||
      summary === this.lastStateSummary
    ) {
      return;
    }
    this.lastStateSummary = summary;
    const instructions = summary.trim()
      ? `${this.baseInstructions}\n\n<live_state>\n${summary.trim()}\n</live_state>`
      : this.baseInstructions;
    this.send({
      type: "session.update",
      session: {
        type: "realtime",
        instructions,
      },
    });
  }

  /**
   * Injects an out-of-band update (e.g. Company sign-in completed in another
   * tab, or user clicked Approve on a proposal card) so Iris reacts aloud.
   */
  notifyEvent(note: string): void {
    if (!this.running || !this.dc || this.dc.readyState !== "open") return;
    this.send({
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: `[System update: ${note}]` }],
      },
    });
    this.send({ type: "response.create" });
  }

  stop(): void {
    this.running = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.dc) {
      this.dc.onmessage = null;
      this.dc.close();
      this.dc = null;
    }
    if (this.pc) {
      this.pc.ontrack = null;
      this.pc.close();
      this.pc = null;
    }
    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl.srcObject = null;
      this.audioEl = null;
    }
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    this.analyser = null;
    this.currentUserPartial = "";
    this.currentAssistantText = "";
    this.callbacks.onLevel(0);
    this.callbacks.onUserSpeaking(false);
    this.callbacks.onAssistantSpeaking(false);
    this.callbacks.onUserPartialTranscript("");
  }

  private send(payload: Record<string, unknown>): void {
    if (this.dc && this.dc.readyState === "open") {
      this.dc.send(JSON.stringify(payload));
    }
  }

  private startLevelLoop(): void {
    if (!this.analyser) return;
    const samples = new Float32Array(this.analyser.fftSize);
    const tick = () => {
      if (!this.running || !this.analyser) return;
      if (this.muted) {
        this.callbacks.onLevel(0);
      } else {
        this.analyser.getFloatTimeDomainData(samples);
        let sumSq = 0;
        for (let i = 0; i < samples.length; i += 1) {
          const s = samples[i] ?? 0;
          sumSq += s * s;
        }
        this.callbacks.onLevel(Math.sqrt(sumSq / samples.length));
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private handleEvent(raw: string): void {
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    const type = typeof ev.type === "string" ? ev.type : "";
    switch (type) {
      case "input_audio_buffer.speech_started":
        this.currentUserPartial = "";
        this.callbacks.onUserSpeaking(true);
        break;
      case "input_audio_buffer.speech_stopped":
        this.callbacks.onUserSpeaking(false);
        break;
      case "conversation.item.input_audio_transcription.delta": {
        const delta = typeof ev.delta === "string" ? ev.delta : "";
        if (delta) {
          this.currentUserPartial += delta;
          this.callbacks.onUserPartialTranscript(this.currentUserPartial);
        }
        break;
      }
      case "conversation.item.input_audio_transcription.completed": {
        const transcript =
          typeof ev.transcript === "string" ? ev.transcript.trim() : "";
        this.currentUserPartial = "";
        this.callbacks.onUserPartialTranscript("");
        if (transcript) {
          this.callbacks.onUserTranscript(transcript);
        }
        break;
      }
      case "output_audio_buffer.started":
        this.callbacks.onAssistantSpeaking(true);
        break;
      case "output_audio_buffer.stopped":
      case "output_audio_buffer.cleared":
        this.callbacks.onAssistantSpeaking(false);
        break;
      case "response.output_audio_transcript.delta": {
        const delta = typeof ev.delta === "string" ? ev.delta : "";
        if (delta) {
          this.currentAssistantText += delta;
          this.callbacks.onAssistantDelta(delta);
        }
        break;
      }
      case "response.output_audio_transcript.done": {
        const text =
          typeof ev.transcript === "string"
            ? ev.transcript.trim()
            : this.currentAssistantText.trim();
        this.currentAssistantText = "";
        if (text) {
          this.callbacks.onAssistantTranscript(text);
        }
        break;
      }
      case "response.function_call_arguments.done": {
        const name = typeof ev.name === "string" ? ev.name : "";
        const callId = typeof ev.call_id === "string" ? ev.call_id : "";
        const rawArgs = typeof ev.arguments === "string" ? ev.arguments : "{}";
        if (name && callId) {
          void this.executeToolCall(name, callId, rawArgs);
        }
        break;
      }
      case "error": {
        const errObj = ev.error as { message?: string } | undefined;
        if (errObj?.message) {
          this.callbacks.onError(`OpenAI Realtime: ${errObj.message}`);
        }
        break;
      }
      default:
        break;
    }
  }

  private async executeToolCall(
    name: string,
    callId: string,
    rawArgs: string,
  ): Promise<void> {
    let args: Record<string, unknown>;
    try {
      args = JSON.parse(rawArgs) as Record<string, unknown>;
    } catch {
      args = {};
    }

    let output: Record<string, unknown>;
    try {
      output = await this.callbacks.onToolCall(name, args);
    } catch (err) {
      output = {
        ok: false,
        error: err instanceof Error ? err.message : "Tool execution failed.",
      };
    }

    this.send({
      type: "conversation.item.create",
      item: {
        type: "function_call_output",
        call_id: callId,
        output: JSON.stringify(output),
      },
    });
    this.send({ type: "response.create" });
  }
}
