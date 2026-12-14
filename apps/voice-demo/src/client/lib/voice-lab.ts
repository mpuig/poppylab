export type VoiceMode = "vad" | "jev" | "parallel";

const verdicts = [
  "complete",
  "hold",
  "unavailable",
  "timeout",
  "no_transcript",
  "cancelled",
  "conflict",
] as const;

export type VoiceLabTurn = {
  mode: VoiceMode;
  responseMs: number | null;
  interruptionMs: number | null;
  gateMs: number | null;
  interrupted: boolean;
  firstTextMs?: number;
  checkMs?: number;
  verdict?: (typeof verdicts)[number];
  interruptionSource?: "stop" | "speech";
  cancelled?: true;
  toolsBlocked?: true;
};

function timing(value: number | null | undefined) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

export class VoiceLabCapture {
  private turns: VoiceLabTurn[] = [];
  private dropped = 0;

  beginTurn(mode: VoiceMode): VoiceLabTurn {
    const turn: VoiceLabTurn = {
      mode,
      responseMs: null,
      interruptionMs: null,
      gateMs: null,
      interrupted: false,
    };
    if (this.turns.length === 500) {
      this.turns.shift();
      this.dropped++;
    }
    this.turns.push(turn);
    return turn;
  }

  exportJson(): string {
    return JSON.stringify({
      version: 1,
      ...(this.turns.length === 500 && { droppedTurns: this.dropped }),
      // Project each field; never serialize the live record or response metadata.
      turns: this.turns.map((turn) => ({
        mode:
          turn.mode === "jev" || turn.mode === "parallel" ? turn.mode : "vad",
        responseMs: timing(turn.responseMs),
        interruptionMs: timing(turn.interruptionMs),
        gateMs: timing(turn.gateMs),
        interrupted: turn.interrupted === true,
        firstTextMs: timing(turn.firstTextMs) ?? undefined,
        checkMs: timing(turn.checkMs) ?? undefined,
        verdict: verdicts.find((v) => v === turn.verdict),
        interruptionSource:
          turn.interruptionSource === "stop" ||
          turn.interruptionSource === "speech"
            ? turn.interruptionSource
            : undefined,
        cancelled: turn.cancelled === true || undefined,
        toolsBlocked: turn.toolsBlocked === true || undefined,
      })),
    });
  }
}
