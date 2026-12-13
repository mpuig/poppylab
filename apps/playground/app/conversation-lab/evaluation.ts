export const comparisonModes = ["vad", "jev"] as const;
export type ComparisonMode = (typeof comparisonModes)[number];
export const modes = [...comparisonModes, "parallel"] as const;
export type Mode = (typeof modes)[number];
export const modeLabels: Record<Mode, string> = {
  vad: "Semantic VAD",
  jev: "VAD + Jev (serial)",
  parallel: "Parallel Jev (experimental)",
};

export const scenarios = [
  {
    id: "pause",
    name: "Pause mid-thought",
    en: "Move my regular delivery to… [pause for two seconds] Saturday morning.",
    es: "Cambia mi entrega habitual al… [pausa de dos segundos] sábado por la mañana.",
    cue: "Does it wait through the pause, then respond once the thought is finished?",
  },
  {
    id: "complete",
    name: "Finish a clear request",
    en: "What time is my delivery on Saturday?",
    es: "¿A qué hora llega mi entrega el sábado?",
    cue: "Does it respond promptly once the question is complete?",
  },
  {
    id: "correction",
    name: "Cut in with a correction",
    en: "Wait, not Saturday. Could you check Sunday instead?",
    es: "Espera, el sábado no. ¿Puedes mirar el domingo?",
    cue: "For both runs, start this clip while the assistant is speaking. Does it yield and follow the correction?",
  },
] as const;
export type Language = "en" | "es";
export type ScenarioId = (typeof scenarios)[number]["id"];

export const outcomeLabels = {
  expected: "Handled as expected",
  early: "Spoke too soon",
  late: "Too late / no reply",
  missed: "Missed the interruption or correction",
} as const;
export type Outcome = keyof typeof outcomeLabels;
export type Pair = Partial<Record<ComparisonMode, Outcome | undefined>>;

export function summarizePairs(pairs: readonly Pair[]) {
  const complete = pairs.filter((pair) => pair.vad && pair.jev);
  const count = (mode: ComparisonMode) =>
    complete.filter((pair) => pair[mode] === "expected").length;
  return { count: complete.length, vad: count("vad"), jev: count("jev") };
}

export const timingFields = ["responseMs", "interruptionMs", "gateMs"] as const;
type TimingField = (typeof timingFields)[number];
export type VoiceTurn = {
  mode: Mode;
  interrupted: boolean;
} & Record<TimingField, number | null>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTiming(value: unknown): value is number | null {
  return (
    value === null ||
    (typeof value === "number" && Number.isFinite(value) && value >= 0)
  );
}

export function parseVoiceRun(text: string): VoiceTurn[] {
  const payload: unknown = JSON.parse(text);
  if (
    !isRecord(payload) ||
    payload.version !== 1 ||
    !Array.isArray(payload.turns)
  ) {
    throw new Error(
      "Expected a version 1 voice metrics file with a turns array.",
    );
  }
  return payload.turns.map((turn: unknown, index: number) => {
    if (!isRecord(turn)) throw new Error(`Invalid voice turn ${index + 1}.`);
    const { interrupted, responseMs, interruptionMs, gateMs } = turn;
    const mode = modes.find((supportedMode) => supportedMode === turn.mode);
    if (
      mode === undefined ||
      typeof interrupted !== "boolean" ||
      !isTiming(responseMs) ||
      !isTiming(interruptionMs) ||
      !isTiming(gateMs)
    ) {
      throw new Error(
        `Invalid mode, interruption flag, or timing in turn ${index + 1}.`,
      );
    }
    return { mode, interrupted, responseMs, interruptionMs, gateMs };
  });
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  const upper = values[mid]!;
  const lower = values[mid - 1] ?? upper;
  return values.length % 2 ? upper : lower + (upper - lower) / 2;
}

export function summarizeVoiceTurns(turns: readonly VoiceTurn[], mode: Mode) {
  const group = turns.filter((turn) => turn.mode === mode);
  const timing = (field: TimingField) => {
    const values = group
      .map((turn) => turn[field])
      .filter((value) => value !== null);
    return { median: median(values), count: values.length };
  };
  return {
    count: group.length,
    interrupted: group.filter((turn) => turn.interrupted).length,
    responseMs: timing("responseMs"),
    interruptionMs: timing("interruptionMs"),
    gateMs: timing("gateMs"),
  };
}
