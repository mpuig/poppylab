import { expect, it } from "vitest";
import {
  chatModels,
  needsKey,
  restoreModelSettings,
  MODEL_STORAGE_KEY,
} from "./model-options";

it("offers exactly the free model, Luna low, Sonnet 5 and the keyless protocol demo", () => {
  expect(chatModels.map((p) => [p.id, p.model])).toEqual([
    ["free", "gemma-4"],
    ["openai-compatible", "gpt-6-luna"],
    ["anthropic", "sonnet-5"],
    ["demo", "none"],
  ]);
  expect(chatModels[1].detail).toBe("Low reasoning");
  expect(chatModels.filter((p) => needsKey(p.id)).map((p) => p.id)).toEqual([
    "openai-compatible",
    "anthropic",
  ]);
});

it("restores a legacy browser key only for its provider and replaces old model names", () => {
  expect(MODEL_STORAGE_KEY).toBe("poppy.model.v1");
  expect(
    restoreModelSettings({
      provider: "anthropic",
      model: "old-model",
      apiKey: "fixture-a",
    }),
  ).toEqual({
    choice: { provider: "anthropic", model: "sonnet-5" },
    remembered: { anthropic: "fixture-a" },
  });
});

it("ignores malformed credentials, unsupported providers and stale legacy keys", () => {
  for (const provider of ["demo", "free", "removed"]) {
    expect(
      restoreModelSettings({ provider, apiKey: "fixture-a" }).remembered,
    ).toEqual({});
  }
  expect(
    restoreModelSettings({ provider: "anthropic", apiKey: 123 }).remembered,
  ).toEqual({});
  expect(
    restoreModelSettings({
      provider: "anthropic",
      apiKey: "stale-fixture",
      keys: {
        "openai-compatible": "fixture-o",
        anthropic: "a".repeat(2049),
        demo: "unused-fixture",
      },
    }),
  ).toEqual({
    choice: { provider: "anthropic", model: "sonnet-5" },
    remembered: { "openai-compatible": "fixture-o" },
  });
});
