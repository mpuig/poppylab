import { describe, expect, it } from "vitest";
import {
  comparisonModes,
  modes,
  parseVoiceRun,
  scenarios,
  summarizePairs,
  summarizeVoiceTurns,
} from "./evaluation";

const baseline = {
  mode: "vad",
  responseMs: 410,
  interruptionMs: null,
  gateMs: null,
  interrupted: false,
};
const jev = {
  mode: "jev",
  responseMs: 510,
  interruptionMs: 85,
  gateMs: 110,
  interrupted: true,
};
const parallel = {
  mode: "parallel",
  responseMs: 400,
  interruptionMs: null,
  gateMs: 520,
  interrupted: false,
};
const run = (turns: unknown[]) => JSON.stringify({ version: 1, turns });

describe("parseVoiceRun", () => {
  it("accepts version 1 and only returns the supported metrics fields", () => {
    expect(
      parseVoiceRun(run([{ ...baseline, transcript: "ignored" }, jev])),
    ).toEqual([baseline, jev]);
    expect(parseVoiceRun(run([]))).toEqual([]);
  });

  it("accepts parallel turns alongside VAD and serial Jev in v1", () => {
    expect(parseVoiceRun(run([baseline, jev, parallel]))).toEqual([
      baseline,
      jev,
      parallel,
    ]);
  });

  it.each([
    "not json",
    "null",
    '{"version":2,"turns":[]}',
    '{"version":1,"turns":{}}',
  ])("rejects invalid envelopes (%s)", (text) =>
    expect(() => parseVoiceRun(text)).toThrow(),
  );

  it.each([
    null,
    { ...baseline, mode: "other" },
    { ...baseline, interruptionMs: -1 },
    { ...baseline, interrupted: "false" },
    { ...baseline, gateMs: undefined },
    { ...baseline, responseMs: "410" },
  ])("rejects an invalid second turn (%j)", (turn) => {
    expect(() => parseVoiceRun(run([baseline, turn]))).toThrow(/turn 2/i);
  });

  it("rejects non-finite timings", () => {
    expect(() =>
      parseVoiceRun(run([baseline]).replace("410", "1e400")),
    ).toThrow(/turn 1/i);
  });
});

describe("summarizeVoiceTurns", () => {
  it("groups by mode, counts interruptions, and distinguishes null from zero", () => {
    const turns = parseVoiceRun(
      run([
        baseline,
        jev,
        parallel,
        { ...baseline, responseMs: 0, interruptionMs: 7, interrupted: true },
        { ...baseline, responseMs: null },
      ]),
    );
    expect(summarizeVoiceTurns(turns, "vad")).toEqual({
      count: 3,
      interrupted: 1,
      responseMs: { median: 205, count: 2 },
      interruptionMs: { median: 7, count: 1 },
      gateMs: { median: null, count: 0 },
    });
    expect(summarizeVoiceTurns(turns, "jev").gateMs).toEqual({
      median: 110,
      count: 1,
    });
    expect(summarizeVoiceTurns(turns, "parallel")).toEqual({
      count: 1,
      interrupted: 0,
      responseMs: { median: 400, count: 1 },
      interruptionMs: { median: null, count: 0 },
      gateMs: { median: 520, count: 1 },
    });
    expect(summarizeVoiceTurns([], "jev").responseMs).toEqual({
      median: null,
      count: 0,
    });
  });
});

describe("summarizePairs", () => {
  it("keeps clip review in A/B while showing all three timing modes", () => {
    expect(comparisonModes).toEqual(["vad", "jev"]);
    expect(modes).toEqual(["vad", "jev", "parallel"]);
  });

  it("compares only clips labeled for both A/B modes", () => {
    expect(
      summarizePairs([
        { vad: "early", jev: "expected" },
        { vad: "expected", jev: "expected" },
        { vad: "expected" },
        { jev: "expected" },
        { vad: "expected", jev: undefined },
        {},
      ]),
    ).toEqual({ count: 2, vad: 1, jev: 2 });
  });
});

it("provides English and Spanish prompts for each turn-taking scenario", () => {
  expect(scenarios.map(({ id }) => id)).toEqual([
    "pause",
    "complete",
    "correction",
  ]);
  for (const { en, es, cue } of scenarios) {
    expect(en).not.toBe(es);
    expect(es.length).toBeGreaterThan(0);
    expect(cue.length).toBeGreaterThan(0);
  }
});
