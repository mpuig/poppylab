import type { ElevenLabsVoice, Language } from "../../shared/types.ts";

export type ElevenLabsConfig = {
  apiKey: string;
  voiceId: string;
  ttsModelId: string;
  language: Language;
};

type QueuedStream = {
  text: string;
  abort: AbortController;
  responsePromise: Promise<Response | null>;
};

const TTS_PCM_SAMPLE_RATE = 24_000;
const STT_PCM_SAMPLE_RATE = 16_000;

/**
 * Low-latency streaming PCM TTS player. Requests raw 24 kHz 16-bit PCM from
 * `/api/elevenlabs/tts`, starts scheduling Web Audio buffers as the very first
 * network chunks arrive (~100-150 ms), chains sentences gaplessly, and supports
 * instant zero-latency barge-in `stop()`.
 */
export class ElevenLabsTtsQueue {
  private queue: QueuedStream[] = [];
  private draining = false;
  private speaking = false;
  private generation = 0;
  private audioCtx: AudioContext | null = null;
  private nextPlayTime = 0;
  private activeSources = new Set<AudioBufferSourceNode>();
  private getConfig: () => ElevenLabsConfig;
  private onSpeakingChange: (speaking: boolean) => void;
  private onError: (message: string) => void;

  constructor(
    getConfig: () => ElevenLabsConfig,
    onSpeakingChange: (speaking: boolean) => void,
    onError: (message: string) => void,
  ) {
    this.getConfig = getConfig;
    this.onSpeakingChange = onSpeakingChange;
    this.onError = onError;
  }

  /** Call inside a user click gesture to unlock Web Audio playback. */
  unlock(): void {
    const ctx = this.ensureContext();
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
  }

  isSpeaking(): boolean {
    return this.speaking;
  }

  enqueue(spokenText: string): void {
    const clean = spokenText.trim();
    if (!clean) return;
    const cfg = this.getConfig();
    const abort = new AbortController();
    const responsePromise = this.fetchPcmStream(clean, cfg, abort.signal);
    this.queue.push({ text: clean, abort, responsePromise });
    if (!this.draining) {
      void this.drain();
    }
  }

  stop(): void {
    this.generation += 1;
    for (const item of this.queue) {
      item.abort.abort();
    }
    this.queue = [];
    for (const src of this.activeSources) {
      try {
        src.onended = null;
        src.stop();
      } catch {
        // Already stopped
      }
    }
    this.activeSources.clear();
    this.nextPlayTime = 0;
    this.draining = false;
    this.setSpeaking(false);
  }

  private ensureContext(): AudioContext {
    if (!this.audioCtx || this.audioCtx.state === "closed") {
      this.audioCtx = new AudioContext();
    }
    return this.audioCtx;
  }

  private setSpeaking(next: boolean): void {
    if (this.speaking !== next) {
      this.speaking = next;
      this.onSpeakingChange(next);
    }
  }

  private async fetchPcmStream(
    text: string,
    cfg: ElevenLabsConfig,
    signal: AbortSignal,
  ): Promise<Response | null> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    if (cfg.apiKey.trim()) {
      headers["x-elevenlabs-api-key"] = cfg.apiKey.trim();
    }
    try {
      const res = await fetch("/api/elevenlabs/tts", {
        method: "POST",
        headers,
        body: JSON.stringify({
          text,
          voiceId: cfg.voiceId,
          modelId: cfg.ttsModelId,
          languageCode: cfg.language,
          format: "pcm",
        }),
        signal,
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        if (!signal.aborted) {
          this.onError(err.error ?? `ElevenLabs TTS error (${res.status})`);
        }
        return null;
      }
      return res;
    } catch {
      return null;
    }
  }

  private async drain(): Promise<void> {
    const myGen = this.generation;
    this.draining = true;

    try {
      while (myGen === this.generation) {
        while (this.queue.length > 0 && myGen === this.generation) {
          const next = this.queue.shift();
          if (!next) break;
          const res = await next.responsePromise;
          if (!res?.body || myGen !== this.generation) continue;
          await this.streamPcmResponse(res.body, myGen);
        }

        if (myGen !== this.generation || this.activeSources.size === 0) {
          break;
        }
        // Wait until either playback finishes OR a new sentence is enqueued
        await this.waitForPlaybackOrQueue(myGen);
        if (this.queue.length === 0) {
          break;
        }
      }
    } finally {
      if (myGen === this.generation) {
        this.draining = false;
        if (this.activeSources.size === 0) {
          this.setSpeaking(false);
        }
      }
    }
  }

  private async streamPcmResponse(
    body: ReadableStream<Uint8Array>,
    myGen: number,
  ): Promise<void> {
    const ctx = this.ensureContext();
    if (ctx.state === "suspended") {
      await ctx.resume().catch(() => {});
    }

    const reader = body.getReader();
    let leftoverByte: number | null = null;

    try {
      while (myGen === this.generation) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;

        // Combine any odd trailing byte from the previous chunk
        let bytes: Uint8Array;
        if (leftoverByte !== null) {
          bytes = new Uint8Array(value.byteLength + 1);
          bytes[0] = leftoverByte;
          bytes.set(value, 1);
          leftoverByte = null;
        } else {
          bytes = value;
        }

        const usableLength = bytes.byteLength - (bytes.byteLength % 2);
        if (bytes.byteLength % 2 === 1) {
          leftoverByte = bytes[bytes.byteLength - 1] ?? null;
        }
        if (usableLength === 0) continue;

        const sampleCount = usableLength / 2;
        const float32 = new Float32Array(sampleCount);
        const view = new DataView(bytes.buffer, bytes.byteOffset, usableLength);
        for (let i = 0; i < sampleCount; i += 1) {
          float32[i] = view.getInt16(i * 2, true) / 32768;
        }

        const buffer = ctx.createBuffer(1, sampleCount, TTS_PCM_SAMPLE_RATE);
        buffer.copyToChannel(float32, 0);

        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);

        const now = ctx.currentTime;
        const startAt = Math.max(now + 0.025, this.nextPlayTime);
        this.nextPlayTime = startAt + buffer.duration;

        this.activeSources.add(source);
        this.setSpeaking(true);

        source.onended = () => {
          this.activeSources.delete(source);
          if (
            this.activeSources.size === 0 &&
            !this.draining &&
            myGen === this.generation
          ) {
            this.setSpeaking(false);
          }
        };

        source.start(startAt);
      }
    } finally {
      reader.releaseLock();
    }
  }

  private waitForPlaybackOrQueue(myGen: number): Promise<void> {
    return new Promise((resolve) => {
      const check = () => {
        if (
          myGen !== this.generation ||
          this.activeSources.size === 0 ||
          this.queue.length > 0
        ) {
          resolve();
          return;
        }
        setTimeout(check, 40);
      };
      check();
    });
  }
}

export async function fetchElevenLabsVoices(
  apiKey: string,
): Promise<ElevenLabsVoice[]> {
  const headers: Record<string, string> = {};
  if (apiKey.trim()) headers["x-elevenlabs-api-key"] = apiKey.trim();
  const res = await fetch("/api/elevenlabs/voices", { headers });
  const data = (await res.json().catch(() => ({}))) as {
    voices?: ElevenLabsVoice[];
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error ?? `Could not load voices (${res.status})`);
  }
  return data.voices ?? [];
}

async function fetchRealtimeSttToken(apiKey: string): Promise<string> {
  const headers: Record<string, string> = {};
  if (apiKey.trim()) headers["x-elevenlabs-api-key"] = apiKey.trim();
  const res = await fetch("/api/elevenlabs/stt-token", {
    method: "POST",
    headers,
  });
  const data = (await res.json().catch(() => ({}))) as {
    token?: string;
    error?: string;
  };
  if (!res.ok || !data.token) {
    throw new Error(
      data.error ?? `Could not get ElevenLabs realtime token (${res.status})`,
    );
  }
  return data.token;
}

function downsampleToInt16Pcm(
  input: Float32Array,
  inputRate: number,
  targetRate: number,
): Int16Array {
  if (inputRate === targetRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i += 1) {
      const s = Math.max(-1, Math.min(1, input[i] ?? 0));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }
  const ratio = inputRate / targetRate;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const out = new Int16Array(outLength);
  for (let i = 0; i < outLength; i += 1) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = input[idx] ?? 0;
    const b = input[Math.min(idx + 1, input.length - 1)] ?? a;
    const sample = Math.max(-1, Math.min(1, a + (b - a) * frac));
    out[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }
  return out;
}

function int16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export type RealtimeVoiceCallbacks = {
  getApiKey: () => string;
  getLanguage: () => Language;
  getSensitivity: () => number; // 0..1 (higher = more sensitive)
  isJevEnabled: () => boolean;
  isAssistantSpeaking: () => boolean;
  isBusy: () => boolean;
  isMuted: () => boolean;
  onLevel: (rms: number) => void;
  onSpeechStateChange: (capturing: boolean) => void;
  onBargeIn: () => void;
  onPartialTranscript: (text: string) => void;
  onCommittedTranscript: (text: string) => void;
  onError: (message: string) => void;
};

const WORKLET_CODE = `
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = [];
    this._buffered = 0;
    this._target = 2048;
  }
  process(inputs) {
    const ch = inputs[0]?.[0];
    if (!ch) return true;
    const copy = new Float32Array(ch.length);
    copy.set(ch);
    this._buffer.push(copy);
    this._buffered += ch.length;
    if (this._buffered >= this._target) {
      const merged = new Float32Array(this._buffered);
      let offset = 0;
      for (const part of this._buffer) {
        merged.set(part, offset);
        offset += part.length;
      }
      this.port.postMessage(merged, [merged.buffer]);
      this._buffer = [];
      this._buffered = 0;
    }
    return true;
  }
}
registerProcessor("pcm-capture-processor", PcmCaptureProcessor);
`;

/**
 * Full-duplex continuous voice controller backed by ElevenLabs Realtime Scribe
 * (`scribe_v2_realtime` over WebSocket):
 * - Streams 16 kHz PCM live while you speak (live partial transcripts!)
 * - Adaptive ambient noise floor + dual end-of-turn detector (silence OR
 *   partial-transcript stability) explicitly sends `commit: true` so turns
 *   never stall on background noise
 * - Gates speaker bleed while Iris is speaking, while allowing instant barge-in
 */
export class ContinuousVoiceController {
  private stream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private workletUrl: string | null = null;
  private ws: WebSocket | null = null;
  private running = false;
  private wsReady = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private commitCheckTimer: ReturnType<typeof setInterval> | null = null;
  private commitFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private activeLanguage: Language | null = null;

  // Adaptive VAD & end-of-turn state
  private noiseFloor = 0.006;
  private lastVoiceAt = 0;
  private lastPartial = "";
  private lastPartialChangeAt = 0;
  private awaitingCommit = false;
  private pendingCommitText = "";
  private bargeInFrames = 0;
  private wasAssistantSpeaking = false;
  private assistantStoppedAt = 0;
  private jevCheckedPartial = "";
  private jevInFlight = false;
  private incompleteHoldUntil = 0;

  private callbacks: RealtimeVoiceCallbacks;

  constructor(callbacks: RealtimeVoiceCallbacks) {
    this.callbacks = callbacks;
  }

  async start(): Promise<void> {
    if (this.running) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone API is not available in this browser.");
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });

    const audioCtx = new AudioContext();
    const source = audioCtx.createMediaStreamSource(stream);

    const blob = new Blob([WORKLET_CODE], { type: "application/javascript" });
    const workletUrl = URL.createObjectURL(blob);
    await audioCtx.audioWorklet.addModule(workletUrl);

    const workletNode = new AudioWorkletNode(audioCtx, "pcm-capture-processor");
    workletNode.port.onmessage = (ev: MessageEvent<Float32Array>) => {
      this.handleMicFrame(ev.data, audioCtx.sampleRate);
    };

    // Connect through a zero-gain node so the worklet processes without echo
    const silentGain = audioCtx.createGain();
    silentGain.gain.value = 0;
    source.connect(workletNode);
    workletNode.connect(silentGain);
    silentGain.connect(audioCtx.destination);

    this.stream = stream;
    this.audioCtx = audioCtx;
    this.workletNode = workletNode;
    this.workletUrl = workletUrl;
    this.running = true;
    this.resetTurnState();

    this.commitCheckTimer = setInterval(() => this.checkEndOfTurn(), 120);

    await this.openSocket();
  }

  /** Reconnects Scribe with the updated language if voice is active. */
  async updateLanguage(): Promise<void> {
    if (!this.running) return;
    const nextLang = this.callbacks.getLanguage();
    if (nextLang === this.activeLanguage) return;
    this.closeSocket();
    await this.openSocket();
  }

  stop(): void {
    this.running = false;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.commitCheckTimer !== null) {
      clearInterval(this.commitCheckTimer);
      this.commitCheckTimer = null;
    }
    if (this.commitFallbackTimer !== null) {
      clearTimeout(this.commitFallbackTimer);
      this.commitFallbackTimer = null;
    }
    this.closeSocket();
    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      this.workletNode.disconnect();
      this.workletNode = null;
    }
    if (this.workletUrl) {
      URL.revokeObjectURL(this.workletUrl);
      this.workletUrl = null;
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
    this.resetTurnState();
    this.callbacks.onLevel(0);
    this.callbacks.onSpeechStateChange(false);
    this.callbacks.onPartialTranscript("");
  }

  private resetTurnState(): void {
    this.lastPartial = "";
    this.lastPartialChangeAt = 0;
    this.lastVoiceAt = 0;
    this.awaitingCommit = false;
    this.pendingCommitText = "";
    this.jevCheckedPartial = "";
    this.jevInFlight = false;
    this.incompleteHoldUntil = 0;
    if (this.commitFallbackTimer !== null) {
      clearTimeout(this.commitFallbackTimer);
      this.commitFallbackTimer = null;
    }
  }

  private baseThreshold(): number {
    const sensitivity = Math.min(
      1,
      Math.max(0, this.callbacks.getSensitivity()),
    );
    return 0.055 - sensitivity * 0.042;
  }

  private speechThreshold(): number {
    return Math.max(this.baseThreshold(), this.noiseFloor * 2.5);
  }

  private async openSocket(): Promise<void> {
    if (!this.running) return;
    try {
      const token = await fetchRealtimeSttToken(this.callbacks.getApiKey());
      if (!this.running) return;

      const lang = this.callbacks.getLanguage();
      this.activeLanguage = lang;

      const params = new URLSearchParams({
        token,
        model_id: "scribe_v2_realtime",
        audio_format: "pcm_16000",
        language_code: lang,
        commit_strategy: "manual",
      });

      const ws = new WebSocket(
        `wss://api.elevenlabs.io/v1/speech-to-text/realtime?${params.toString()}`,
      );
      this.ws = ws;
      this.wsReady = false;

      ws.onopen = () => {
        if (this.ws !== ws) return;
        this.wsReady = true;
      };

      ws.onmessage = (ev) => {
        if (this.ws !== ws || typeof ev.data !== "string") return;
        this.handleSocketMessage(ev.data);
      };

      ws.onerror = () => {
        if (this.ws !== ws) return;
        this.wsReady = false;
      };

      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.wsReady = false;
        this.ws = null;
        if (this.running) {
          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            void this.openSocket();
          }, 1200);
        }
      };
    } catch (err) {
      this.callbacks.onError(
        err instanceof Error
          ? err.message
          : "Could not connect ElevenLabs Realtime STT.",
      );
    }
  }

  private closeSocket(): void {
    this.wsReady = false;
    if (this.ws) {
      const sock = this.ws;
      this.ws = null;
      sock.onclose = null;
      sock.onmessage = null;
      sock.onerror = null;
      if (
        sock.readyState === WebSocket.OPEN ||
        sock.readyState === WebSocket.CONNECTING
      ) {
        sock.close();
      }
    }
  }

  private checkEndOfTurn(): void {
    if (
      !this.running ||
      this.awaitingCommit ||
      !this.lastPartial ||
      this.callbacks.isMuted() ||
      this.callbacks.isBusy()
    ) {
      return;
    }

    const now = performance.now();
    const silentFor = this.lastVoiceAt > 0 ? now - this.lastVoiceAt : 0;
    const stableFor =
      this.lastPartialChangeAt > 0 ? now - this.lastPartialChangeAt : 0;
    const wordCount = this.lastPartial.split(/\s+/).filter(Boolean).length;

    // When Jev is enabled, run a ~100ms semantic end-of-turn check after a
    // brief 300ms pause: commit immediately if complete, or wait patiently if
    // the user paused mid-sentence.
    if (
      this.callbacks.isJevEnabled() &&
      !this.jevInFlight &&
      this.jevCheckedPartial !== this.lastPartial &&
      silentFor >= 300 &&
      stableFor >= 180
    ) {
      const checked = this.lastPartial;
      this.jevCheckedPartial = checked;
      this.jevInFlight = true;
      void fetch("/api/jev/turn-end", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          text: checked,
          language: this.callbacks.getLanguage(),
        }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { enabled?: boolean; complete?: number } | null) => {
          this.jevInFlight = false;
          if (
            !this.running ||
            this.awaitingCommit ||
            this.lastPartial !== checked ||
            !data?.enabled ||
            typeof data.complete !== "number"
          ) {
            return;
          }
          if (data.complete >= 0.78) {
            this.triggerCommit();
          } else if (data.complete <= 0.35) {
            this.incompleteHoldUntil = performance.now() + 1800;
          }
        })
        .catch(() => {
          this.jevInFlight = false;
        });
      return;
    }

    // If Jev flagged this phrase as mid-sentence, wait until hold expires
    if (now < this.incompleteHoldUntil && stableFor < 2100) {
      return;
    }

    // Commit faster for short 1-2 word replies ("Sí", "No", "Vale"), and
    // reliably commit longer utterances on silence OR stable partial text.
    const isShort = wordCount <= 2;
    const shouldCommit = isShort
      ? (silentFor >= 500 && stableFor >= 250) || stableFor >= 850
      : (silentFor >= 700 && stableFor >= 350) || stableFor >= 1150;

    if (!shouldCommit) return;

    this.triggerCommit();
  }

  private triggerCommit(): void {
    const candidate = this.lastPartial.trim();
    if (!candidate) return;
    this.awaitingCommit = true;
    this.pendingCommitText = candidate;

    if (this.wsReady && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(
        JSON.stringify({
          message_type: "input_audio_chunk",
          audio_base_64: "",
          commit: true,
          sample_rate: STT_PCM_SAMPLE_RATE,
        }),
      );
    }

    // Safety net: if Scribe doesn't answer within 450ms, commit locally so
    // the UI never gets stuck waiting on a partial transcript.
    this.commitFallbackTimer = setTimeout(() => {
      if (!this.awaitingCommit) return;
      const text = this.lastPartial.trim() || candidate;
      this.resetTurnState();
      this.callbacks.onPartialTranscript("");
      this.callbacks.onSpeechStateChange(false);
      if (text && !this.callbacks.isMuted()) {
        this.callbacks.onCommittedTranscript(text);
      }
    }, 450);
  }

  private handleSocketMessage(raw: string): void {
    let msg: {
      message_type?: string;
      text?: string;
      error?: string;
    };
    try {
      msg = JSON.parse(raw) as typeof msg;
    } catch {
      return;
    }

    switch (msg.message_type) {
      case "partial_transcript": {
        if (this.awaitingCommit) break;
        const text = (msg.text ?? "").trim();
        if (text !== this.lastPartial) {
          this.lastPartial = text;
          this.lastPartialChangeAt = text ? performance.now() : 0;
        }
        this.callbacks.onPartialTranscript(text);
        this.callbacks.onSpeechStateChange(text.length > 0);
        break;
      }
      case "committed_transcript": {
        const text = (msg.text ?? "").trim() || this.pendingCommitText;
        this.resetTurnState();
        this.callbacks.onPartialTranscript("");
        this.callbacks.onSpeechStateChange(false);
        if (text && !this.callbacks.isMuted()) {
          this.callbacks.onCommittedTranscript(text);
        }
        break;
      }
      case "error":
      case "auth_error":
      case "quota_exceeded":
      case "rate_limited": {
        if (msg.error) {
          this.callbacks.onError(`ElevenLabs Realtime STT: ${msg.error}`);
        }
        break;
      }
      default:
        break;
    }
  }

  private handleMicFrame(samples: Float32Array, sampleRate: number): void {
    if (!this.running) return;
    const now = performance.now();

    let sumSq = 0;
    for (let i = 0; i < samples.length; i += 1) {
      const s = samples[i] ?? 0;
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / samples.length);

    if (this.callbacks.isMuted()) {
      this.callbacks.onLevel(0);
      return;
    }
    this.callbacks.onLevel(rms);

    const speaking = this.callbacks.isAssistantSpeaking();
    if (this.wasAssistantSpeaking && !speaking) {
      this.assistantStoppedAt = now;
    }
    this.wasAssistantSpeaking = speaking;

    const threshold = this.speechThreshold();

    // While Iris is speaking, require 3 consecutive loud frames (~130ms) to
    // trigger barge-in so speaker echo or pops never accidentally mute Iris.
    if (speaking) {
      const bargeThreshold = Math.max(threshold * 2.4, 0.065);
      if (rms >= bargeThreshold) {
        this.bargeInFrames += 1;
        if (this.bargeInFrames >= 3) {
          this.bargeInFrames = 0;
          this.callbacks.onBargeIn();
          this.lastVoiceAt = now;
        } else {
          return;
        }
      } else {
        this.bargeInFrames = 0;
        return;
      }
    } else {
      this.bargeInFrames = 0;
    }

    // Brief 100ms cooldown after Iris stops so fast "Sí"/"No" answers aren't clipped
    if (!speaking && now - this.assistantStoppedAt < 100) {
      return;
    }

    if (this.callbacks.isBusy() && !speaking) {
      return;
    }

    // Update adaptive ambient noise floor when below speech threshold
    if (rms < threshold) {
      this.noiseFloor = this.noiseFloor * 0.96 + rms * 0.04;
    } else {
      this.lastVoiceAt = now;
    }

    if (
      this.awaitingCommit ||
      !this.wsReady ||
      !this.ws ||
      this.ws.readyState !== WebSocket.OPEN
    ) {
      return;
    }

    const pcm16 = downsampleToInt16Pcm(
      samples,
      sampleRate,
      STT_PCM_SAMPLE_RATE,
    );
    this.ws.send(
      JSON.stringify({
        message_type: "input_audio_chunk",
        audio_base_64: int16ToBase64(pcm16),
        commit: false,
        sample_rate: STT_PCM_SAMPLE_RATE,
      }),
    );
  }
}
