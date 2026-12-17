"use client";
import {
  useEffect,
  useId,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import { chatModels, needsKey, type ModelConfig } from "@/lib/model-options";
import { createModelSettingsStore } from "@/lib/model-settings-store";
import { TurnstileCheck } from "./turnstile";

// Committed settings are shared by every mount; input drafts belong to each form.
const modelSettings = createModelSettingsStore({
  local: () => localStorage,
  session: () => sessionStorage,
  subscribeToStorage(listener) {
    window.addEventListener("storage", listener);
    return () => window.removeEventListener("storage", listener);
  },
  availability: async () => {
    const response = await fetch("/api/model");
    return response.ok ? await response.json() : {};
  },
});

const FREE_LINE =
  "A small free model with a daily limit: what you type is sent to Cloudflare Workers AI, and nothing here is real.";
export function ModelSettings({
  onChange,
  disabled,
}: {
  onChange: (config: ModelConfig) => void;
  disabled: boolean;
}) {
  const settings = useSyncExternalStore(
    modelSettings.subscribe,
    modelSettings.getSnapshot,
    modelSettings.getServerSnapshot,
  );
  useEffect(() => {
    // The subscription can refresh a stale snapshot before this mount's effect.
    if (
      settings.ready &&
      settings.active === modelSettings.getSnapshot().active
    )
      onChange(settings.active);
  }, [onChange, settings.active, settings.ready]);
  return (
    <section className="model-settings" aria-label="Model settings">
      <ModelSettingsForm
        key={settings.revision}
        settings={settings}
        disabled={disabled}
      />
      {settings.active.provider === "free" &&
        settings.free.available &&
        settings.free.siteKey && (
          <TurnstileCheck siteKey={settings.free.siteKey} />
        )}
    </section>
  );
}

function ModelSettingsForm({
  settings,
  disabled,
}: {
  settings: ReturnType<typeof modelSettings.getSnapshot>;
  disabled: boolean;
}) {
  const {
    active: applied,
    defaults,
    free,
    remembered,
    notice,
    ready,
  } = settings;
  const [draft, setDraft] = useState<{
    provider: ModelConfig["provider"];
    apiKey?: string;
  }>();
  const [optIn, setOptIn] = useState<boolean>();
  const [expanded, setExpanded] = useState<boolean>();
  const providerId = useId(),
    apiKeyId = useId();
  // Selecting a provider does not copy its remembered key into the draft.
  const selected = draft
    ? modelSettings.configFor(draft.provider, remembered)
    : applied;
  const config =
    draft?.apiKey === undefined
      ? selected
      : { ...selected, apiKey: draft.apiKey };
  const open =
    expanded ??
    (!!draft ||
      optIn !== undefined ||
      (needsKey(applied.provider) &&
        !applied.apiKey &&
        !defaults[applied.provider]?.configured));
  const remember =
    optIn ??
    (needsKey(config.provider) &&
      !!config.apiKey &&
      remembered[config.provider] === config.apiKey);
  const definition = chatModels.find((p) => p.id === applied.provider)!;
  const server =
    needsKey(config.provider) && defaults[config.provider]?.configured;
  const freeNote = (
    <p className="settings-note free-note">
      {FREE_LINE}
      {!free.available && free.reason ? ` ${free.reason}` : ""}
    </p>
  );
  function save(event: FormEvent) {
    event.preventDefault();
    if (
      disabled ||
      !ready ||
      (needsKey(config.provider) && !server && !config.apiKey.trim())
    )
      return;
    modelSettings.save(config, optIn);
  }
  return (
    <>
      <button
        className="model-toggle"
        type="button"
        aria-expanded={open}
        onClick={() => {
          setExpanded(!open);
          setDraft(undefined);
          setOptIn(undefined);
        }}
        disabled={disabled || !ready}
      >
        <span>
          {definition.id === "demo"
            ? "Demo mode · guided examples, no key needed"
            : definition.id === "free"
              ? "Free model (limited) · no key needed"
              : `${definition.label} · ${definition.model}${definition.detail ? " · low" : ""}`}
        </span>
        <span>
          {open
            ? "Close"
            : !needsKey(definition.id)
              ? "Use your own model"
              : "Model settings"}
        </span>
      </button>
      {!open && applied.provider === "free" && freeNote}
      {chatModels.map(({ id, label }) => {
        if (!needsKey(id)) return null;
        const stored = remembered[id];
        const pageKey = modelSettings.configFor(id).apiKey;
        if (!stored && !pageKey) return null;
        return (
          <p className="settings-note" key={id}>
            {stored
              ? `A ${label} key is remembered in this browser’s storage.`
              : `${label} key is kept in this page only.`}{" "}
            {stored &&
              pageKey &&
              stored !== pageKey &&
              "A different key is also kept in this page’s memory. "}
            <button
              type="button"
              className="text-button"
              disabled={disabled}
              onClick={() => modelSettings.forgetKey(id)}
            >
              Forget {label} key
            </button>
          </p>
        );
      })}
      {open && (
        <form onSubmit={save} className="model-config">
          <div>
            <label htmlFor={providerId}>Provider</label>
            <select
              id={providerId}
              value={config.provider}
              disabled={disabled}
              onChange={(e) => {
                const option = chatModels.find((p) => p.id === e.target.value)!;
                setDraft({ provider: option.id });
                setOptIn(undefined);
              }}
            >
              {chatModels.map((p) => (
                <option value={p.id} key={p.id}>
                  {p.id === "demo"
                    ? "Protocol demo · no model, no key"
                    : p.id === "free"
                      ? "Free model (limited) · no key"
                      : `${p.label} · ${p.model}${p.detail ? " / low" : ""}`}
                </option>
              ))}
            </select>
          </div>
          {needsKey(config.provider) ? (
            <div>
              <label htmlFor={apiKeyId}>API key</label>
              <input
                key={config.provider}
                id={apiKeyId}
                type="password"
                autoComplete="off"
                spellCheck={false}
                maxLength={2048}
                disabled={disabled}
                required={!server}
                value={config.apiKey}
                placeholder={
                  server
                    ? "Leave blank to use the local environment key"
                    : "Paste your API key"
                }
                onChange={(e) =>
                  setDraft({
                    provider: config.provider,
                    apiKey: e.target.value,
                  })
                }
              />
            </div>
          ) : config.provider === "free" ? (
            freeNote
          ) : (
            <p className="settings-note demo-note">
              No model and no key. Simple keyword rules call the Company&apos;s
              tools and show its raw answers, so you can watch the protocol.
              Proposals still wait for your approval.
            </p>
          )}
          {needsKey(config.provider) && (
            <>
              <label className="settings-check">
                <input
                  type="checkbox"
                  checked={remember}
                  disabled={disabled}
                  onChange={(e) => setOptIn(e.target.checked)}
                />{" "}
                Remember this provider’s key on this device
              </label>
              <p className="settings-note">
                {remember
                  ? "If you save with this checked, the key is stored unencrypted in this browser until you forget it. Scripts on this site and anyone with access to this browser profile can read it. Use this only on a device you trust."
                  : "If you save with this unchecked, the key stays in this page only. Any key remembered for this provider is removed from browser storage."}{" "}
                It passes through this server to your provider for each message,
                never to the Company or the model context. Local environment
                keys stay on the server.
              </p>
            </>
          )}
          <div className="settings-actions">
            <button
              className="connect-button"
              type="submit"
              disabled={disabled}
            >
              Save model
            </button>
            <button
              type="button"
              className="text-button"
              disabled={disabled}
              onClick={modelSettings.forgetAll}
            >
              Forget all keys and saved model settings
            </button>
            {needsKey(config.provider) && (
              <button
                type="button"
                className="text-button"
                disabled={disabled}
                onClick={modelSettings.tryDemo}
              >
                No key? Try the protocol demo
              </button>
            )}
          </div>
        </form>
      )}
      {notice && (
        <p role="status" className="settings-note">
          {notice}
        </p>
      )}
    </>
  );
}
