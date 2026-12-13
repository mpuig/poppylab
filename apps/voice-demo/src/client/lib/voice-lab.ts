export type VoiceMode = "vad" | "jev" | "parallel";

export type VoiceLabTurn = {
  mode: VoiceMode;
  responseMs: number | null;
  interruptionMs: number | null;
  gateMs: number | null;
  interrupted: boolean;
};

export class VoiceLabCapture {
  private turns: VoiceLabTurn[] = [];

  beginTurn(mode: VoiceMode): VoiceLabTurn {
    const turn: VoiceLabTurn = {
      mode,
      responseMs: null,
      interruptionMs: null,
      gateMs: null,
      interrupted: false,
    };
    if (this.turns.length === 500) this.turns.shift();
    this.turns.push(turn);
    return turn;
  }

  exportJson(): string {
    return JSON.stringify({
      version: 1,
      turns: this.turns.map(
        ({ mode, responseMs, interruptionMs, gateMs, interrupted }) => ({
          mode,
          responseMs,
          interruptionMs,
          gateMs,
          interrupted,
        }),
      ),
    });
  }
}
