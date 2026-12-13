import { afterEach, expect, it, vi } from "vitest";
import { repeatLocally } from "./local-repeat.ts";

afterEach(() => vi.unstubAllGlobals());

it("speaks the exact reply only when a matching on-device voice is available", () => {
  const remote = { lang: "en-US", localService: false };
  const local = { lang: "en-GB", localService: true };
  const getVoices = vi
    .fn()
    .mockReturnValueOnce([remote])
    .mockReturnValueOnce([remote, local]);
  const speak = vi.fn();
  const cancel = vi.fn();
  vi.stubGlobal("window", { speechSynthesis: { getVoices, speak, cancel } });
  vi.stubGlobal(
    "SpeechSynthesisUtterance",
    class {
      constructor(readonly text: string) {}
    },
  );
  expect(repeatLocally("Exact reply.", "en")).toBe(false);
  expect(speak).not.toHaveBeenCalled();
  expect(repeatLocally("Exact reply.", "en")).toBe(true);
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(speak).toHaveBeenCalledWith({
    text: "Exact reply.",
    lang: "en-GB",
    voice: local,
  });
});
