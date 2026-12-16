import {
  chatModels,
  freeModel,
  initialModel,
  MODEL_STORAGE_KEY,
  needsKey,
  restoreModelSettings,
  serializeModelSettings,
  type KeyProvider,
  type ModelConfig,
  type ProviderKeys,
  type SavedModelSettings,
} from "./model-options";

const DEMO_STORAGE_KEY = "poppy.model.demo.v1";
type ModelAvailability = {
  providers?: Partial<Record<KeyProvider, { configured: boolean }>>;
  free?: { available: boolean; siteKey?: string; reason?: string };
};

export function createModelSettingsStore({
  local,
  session,
  availability,
  subscribeToStorage,
}: {
  local: () => Storage;
  session: () => Storage;
  availability: () => Promise<ModelAvailability>;
  subscribeToStorage: (
    listener: (event: Pick<StorageEvent, "key" | "storageArea">) => void,
  ) => () => void;
}) {
  const initial = {
    ready: false,
    active: initialModel,
    remembered: {} as ProviderKeys,
    defaults: {} as NonNullable<ModelAvailability["providers"]>,
    free: { available: false } as NonNullable<ModelAvailability["free"]>,
    notice: "",
    revision: 0,
  };
  let state = initial;
  let hasChoice = false;
  const sessionKeys: ProviderKeys = {};
  const listeners = new Set<() => void>();
  let unsubscribeFromStorage: (() => void) | undefined;
  function update(next: Partial<typeof initial>) {
    state = { ...state, ...next };
    for (const notify of listeners) notify();
  }
  function read(storage = local()): SavedModelSettings {
    const raw = storage.getItem(MODEL_STORAGE_KEY);
    try {
      return restoreModelSettings(JSON.parse(raw ?? "null"));
    } catch {
      return restoreModelSettings(null);
    }
  }
  function configFor(
    provider: ModelConfig["provider"],
    remembered = state.remembered,
  ): ModelConfig {
    const { id, model } = chatModels.find((p) => p.id === provider)!;
    return {
      provider: id,
      model,
      apiKey: needsKey(id) ? (sessionKeys[id] ?? remembered[id] ?? "") : "",
    };
  }
  function refreshRemembered(
    event?: Pick<StorageEvent, "key" | "storageArea">,
  ) {
    // A clear() event has a null key. Re-read current storage, not the queued event value.
    if (event && event.key !== null && event.key !== MODEL_STORAGE_KEY) return;
    let remembered: ProviderKeys;
    try {
      const storage = local();
      if (event && event.storageArea !== storage) return;
      ({ remembered } = read(storage));
    } catch {
      return;
    }
    if (
      !chatModels.some(
        ({ id }) => needsKey(id) && remembered[id] !== state.remembered[id],
      )
    )
      return;
    const active = configFor(state.active.provider, remembered);
    // This is not a local save: keep the choice, page-only keys and form drafts.
    update({
      remembered,
      active: active.apiKey === state.active.apiKey ? state.active : active,
    });
  }
  function start() {
    let saved = restoreModelSettings(null);
    let notice = "";
    try {
      saved = read();
    } catch {
      notice =
        "Browser storage is unavailable. Settings will last for this page only.";
    }
    let demo = false;
    try {
      demo = session().getItem(DEMO_STORAGE_KEY) === "1";
    } catch {
      // A blocked session store has no restorable demo choice.
    }
    hasChoice = demo || !!saved.choice;
    update({
      ready: true,
      remembered: saved.remembered,
      active: configFor(
        demo ? "demo" : (saved.choice?.provider ?? "demo"),
        saved.remembered,
      ),
      notice,
    });
    void availability()
      .catch(() => ({}) as ModelAvailability)
      .then(({ providers = {}, free = { available: false } }) => {
        // Availability can suggest a default, never replace a restored or user choice.
        const suggested = chatModels.find(
          ({ id }) => needsKey(id) && providers[id]?.configured,
        );
        update({
          defaults: providers,
          free,
          ...(!hasChoice
            ? {
                active: configFor(
                  suggested?.id ?? (free.available ? "free" : "demo"),
                ),
              }
            : {}),
        });
      });
  }
  function setDemo(chosen: boolean) {
    try {
      if (chosen) session().setItem(DEMO_STORAGE_KEY, "1");
      else session().removeItem(DEMO_STORAGE_KEY);
      return "";
    } catch {
      return "The demo choice could not be updated for reloads in this tab.";
    }
  }
  function apply(
    active: ModelConfig,
    notice: string,
    remembered = state.remembered,
  ) {
    hasChoice = true;
    update({ active, remembered, notice, revision: state.revision + 1 });
  }
  return {
    subscribe(notify: () => void) {
      listeners.add(notify);
      unsubscribeFromStorage ??= subscribeToStorage(refreshRemembered);
      if (state.ready) refreshRemembered();
      else start();
      return () => {
        listeners.delete(notify);
        if (listeners.size === 0) {
          unsubscribeFromStorage?.();
          unsubscribeFromStorage = undefined;
        }
      };
    },
    getSnapshot: () => state,
    getServerSnapshot: () => initial,
    configFor,
    save({ provider, apiKey, model }: ModelConfig, optIn?: boolean) {
      const keyProvider = needsKey(provider) ? provider : null;
      const key = keyProvider ? apiKey.trim() : "";
      if (key.length > 2048) return;
      let remembered = state.remembered;
      let notice = setDemo(false);
      try {
        const saved = read();
        if (keyProvider) {
          // An unchanged checkbox may preserve the same stored key, but only
          // a fresh opt-in can store a new or replacement key.
          const keep = optIn ?? saved.remembered[keyProvider] === key;
          if (keep && key) saved.remembered[keyProvider] = key;
          else delete saved.remembered[keyProvider];
        }
        local().setItem(
          MODEL_STORAGE_KEY,
          serializeModelSettings({
            choice: { provider, model },
            remembered: saved.remembered,
          }),
        );
        remembered = saved.remembered;
      } catch {
        notice =
          `Could not save changes to browser storage. The model works for this page; previously remembered keys may still be stored. ${notice}`.trim();
      }
      if (keyProvider) {
        if (key && remembered[keyProvider] === key)
          delete sessionKeys[keyProvider];
        else sessionKeys[keyProvider] = key;
      }
      apply(configFor(provider, remembered), notice, remembered);
    },
    tryDemo() {
      apply(initialModel, setDemo(true));
    },
    forgetKey(provider: KeyProvider) {
      let remembered = state.remembered;
      let notice = "";
      try {
        const saved = read();
        delete saved.remembered[provider];
        local().setItem(MODEL_STORAGE_KEY, serializeModelSettings(saved));
        remembered = saved.remembered;
        delete sessionKeys[provider];
      } catch {
        // Mask a key we could not remove from storage for the rest of this page.
        sessionKeys[provider] = "";
        notice =
          "Could not forget the stored key. Clear this site’s browser storage to remove it.";
      }
      apply(configFor(state.active.provider, remembered), notice, remembered);
    },
    forgetAll() {
      let notice = setDemo(false);
      let remembered: ProviderKeys = {};
      try {
        local().removeItem(MODEL_STORAGE_KEY);
        for (const { id } of chatModels)
          if (needsKey(id)) delete sessionKeys[id];
      } catch {
        remembered = state.remembered;
        for (const { id } of chatModels) if (needsKey(id)) sessionKeys[id] = "";
        notice =
          `Could not forget all stored keys. Clear this site’s browser storage to remove them. ${notice}`.trim();
      }
      apply(
        state.free.available ? freeModel : initialModel,
        notice || "All saved model settings forgotten.",
        remembered,
      );
    },
  };
}
