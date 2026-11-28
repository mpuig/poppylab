import { expect, it } from "vitest";
import {
  chatModels,
  MODEL_STORAGE_KEY,
  needsKey,
  restoreModel,
  savedModel,
  withoutKey,
} from "./model-options";
it("offers exactly the free model, Luna low, Sonnet 5 and the keyless protocol demo", () => {
  expect(chatModels.map((p) => [p.id, p.model])).toEqual([
    ["free", "gemma-4"],
    ["openai-compatible", "gpt-6-luna"],
    ["anthropic", "sonnet-5"],
    ["demo", "none"],
  ]);
  expect(chatModels[1].detail).toBe("Low reasoning");
  // Neither the free model nor the demo takes a key.
  expect(chatModels.filter((p) => needsKey(p.id)).map((p) => p.id)).toEqual([
    "openai-compatible",
    "anthropic",
  ]);
});
it("restores the browser key but migrates old model names to the fixed model", () => {
  expect(
    restoreModel({
      provider: "anthropic",
      model: "old-model",
      apiKey: "fictional",
    }),
  ).toEqual({ provider: "anthropic", model: "sonnet-5", apiKey: "fictional" });
});
it("keeps the key in local storage only when the person chose to remember it", () => {
  const config = {
    provider: "anthropic" as const,
    apiKey: "sk-fictional",
    model: "sonnet-5",
  };
  // By default: the provider and model, as a preference, and no key.
  const preference = savedModel(config, false);
  expect(JSON.parse(preference)).toEqual({
    provider: "anthropic",
    model: "sonnet-5",
  });
  expect(preference).not.toContain("sk-fictional");
  expect(restoreModel(JSON.parse(preference))).toEqual({
    ...config,
    apiKey: "",
  });
  // Remembered on this device: the key too.
  expect(JSON.parse(savedModel(config, true))).toEqual(config);
  expect(restoreModel(JSON.parse(savedModel(config, true)))).toEqual(config);
  // A provider that takes no key never stores one.
  expect(JSON.parse(savedModel({ ...config, provider: "free" }, true))).toEqual(
    { provider: "free", model: "sonnet-5" },
  );
  // Forgetting the key keeps the preference.
  expect(JSON.parse(withoutKey(config))).toEqual({
    provider: "anthropic",
    model: "sonnet-5",
  });
  expect(MODEL_STORAGE_KEY).toBe("poppy.model.v1");
});
it("does not restore removed providers or malformed credentials", () => {
  expect(restoreModel({ provider: "demo", apiKey: "" })).toEqual({
    provider: "demo",
    apiKey: "",
    model: "none",
  });
  expect(restoreModel({ provider: "google", apiKey: "x" })).toBeNull();
  expect(restoreModel({ provider: "anthropic", apiKey: 123 })).toBeNull();
});
