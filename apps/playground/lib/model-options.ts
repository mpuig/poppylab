export const chatModels = [
  // The deployment's own small model on Workers AI: no key, limited turns.
  { id: "free", label: "Free model (limited)", model: "gemma-4", detail: "" },
  {
    id: "openai-compatible",
    label: "OpenAI compatible",
    model: "gpt-6-luna",
    detail: "Low reasoning",
  },
  { id: "anthropic", label: "Anthropic", model: "sonnet-5", detail: "" },
  // No model and no key: keyword rules call the Company's tools directly.
  { id: "demo", label: "Protocol demo", model: "none", detail: "" },
] as const;
export type KeyProvider = Exclude<
  (typeof chatModels)[number]["id"],
  "demo" | "free"
>;
export const needsKey = (provider: string): provider is KeyProvider =>
  provider === "openai-compatible" || provider === "anthropic";
export type ModelConfig = {
  provider: (typeof chatModels)[number]["id"];
  apiKey: string;
  model: string;
};
/**
 * A first visit starts in demo mode, so the chat works with no key. The
 * free model takes its place where the deployment offers it, and so does
 * a saved choice, or a key configured on the server.
 */
export const initialModel: ModelConfig = {
  provider: "demo",
  apiKey: "",
  model: "none",
};
export const freeModel: ModelConfig = {
  provider: "free",
  apiKey: "",
  model: "gemma-4",
};
export const MODEL_STORAGE_KEY = "poppy.model.v1";
export type ProviderKeys = Partial<Record<KeyProvider, string>>;
export type SavedModelSettings = {
  choice: Omit<ModelConfig, "apiKey"> | null;
  remembered: ProviderKeys;
};

const validKey = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 2048 && !!value.trim();

export function restoreModelSettings(value: unknown): SavedModelSettings {
  const saved = value as Record<string, unknown> | null;
  const option = chatModels.find((p) => p.id === saved?.provider);
  const choice = option ? { provider: option.id, model: option.model } : null;
  const remembered: ProviderKeys = {};
  if (saved && Object.hasOwn(saved, "keys")) {
    const keys = saved.keys as Record<string, unknown> | null;
    for (const { id } of chatModels) {
      if (needsKey(id) && validKey(keys?.[id])) remembered[id] = keys[id];
    }
  } else if (choice && needsKey(choice.provider) && validKey(saved?.apiKey)) {
    // The old single remembered key belongs only to the provider alongside it.
    remembered[choice.provider] = saved.apiKey;
  }
  return { choice, remembered };
}

export function serializeModelSettings({
  choice,
  remembered,
}: SavedModelSettings) {
  return JSON.stringify({ ...choice, keys: remembered });
}
