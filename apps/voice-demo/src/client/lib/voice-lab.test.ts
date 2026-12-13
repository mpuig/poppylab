import { expect, it } from "vitest";
import { VoiceLabCapture } from "./voice-lab.ts";

it("keeps the latest 500 turns and exports only the v1 allowlist across both modes", () => {
  const capture = new VoiceLabCapture();
  capture.beginTurn("jev").gateMs = 1500;
  for (let i = 0; i < 499; i += 1) capture.beginTurn("vad");
  Object.assign(capture.beginTurn("jev"), {
    gateMs: 120,
    transcript: "private",
  });

  const json = capture.exportJson();
  const { version, turns } = JSON.parse(json);
  expect(version).toBe(1);
  expect(turns).toHaveLength(500);
  expect(turns[0].mode).toBe("vad");
  expect(turns.at(-1)).toEqual({
    mode: "jev",
    responseMs: null,
    interruptionMs: null,
    gateMs: 120,
    interrupted: false,
  });
  expect(json).not.toContain("private");
});
