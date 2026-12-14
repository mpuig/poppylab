import { expect, it } from "vitest";
import { VoiceLabCapture } from "./voice-lab.ts";

it("keeps the latest 500 turns and exports only the v1 allowlist across all three modes", () => {
  const capture = new VoiceLabCapture();
  capture.beginTurn("jev").gateMs = 1500;
  for (let i = 0; i < 498; i += 1) capture.beginTurn("vad");
  capture.beginTurn("jev").gateMs = 150;
  expect(JSON.parse(capture.exportJson()).droppedTurns).toBe(0);
  Object.assign(capture.beginTurn("parallel"), {
    responseMs: 100,
    gateMs: 120,
    transcript: "private",
    interruptionSource: "private",
    verdict: "private",
    firstTextMs: { secret: "private" },
    checkMs: Number.NaN,
    toolsBlocked: "private",
    cancelled: "private",
  });

  const json = capture.exportJson();
  const { version, turns, droppedTurns } = JSON.parse(json);
  expect(droppedTurns).toBe(1);
  expect(version).toBe(1);
  expect(turns).toHaveLength(500);
  expect(turns[0].mode).toBe("vad");
  expect(turns.at(-2)).toMatchObject({ mode: "jev", gateMs: 150 });
  expect(turns.at(-1)).toEqual({
    mode: "parallel",
    responseMs: 100,
    interruptionMs: null,
    gateMs: 120,
    interrupted: false,
  });
  expect(json).not.toContain("private");
});
