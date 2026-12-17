import { expect, it, vi } from "vitest";
import { MODEL_STORAGE_KEY } from "./model-options";
import { createModelSettingsStore } from "./model-settings-store";

function storage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    key: (index) => [...data.keys()][index] ?? null,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
    clear: () => data.clear(),
  };
}
function setup() {
  const local = storage();
  const session = storage();
  const availability = vi.fn(async () => ({}));
  type StorageChange = Pick<StorageEvent, "key" | "storageArea">;
  const listeners = new Set<(event: StorageChange) => void>();
  const storageChanged = (key: StorageChange["key"], storageArea = local) => {
    for (const listener of listeners) listener({ key, storageArea });
  };
  const create = (tabSession = session) =>
    createModelSettingsStore({
      local: () => local,
      session: () => tabSession,
      availability,
      subscribeToStorage(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    });
  const load = () => {
    const store = create();
    store.subscribe(() => {});
    return store;
  };
  const saved = () => JSON.parse(local.getItem(MODEL_STORAGE_KEY) ?? "null");
  return { local, session, create, load, saved, availability, storageChanged };
}

it("keeps keys separate and remembers only those explicitly saved, across reloads", () => {
  const { load, saved, session } = setup();
  const store = load();
  store.save({ ...store.configFor("anthropic"), apiKey: "fixture-a" }, true);
  expect(store.configFor("openai-compatible").apiKey).toBe("");
  store.save(
    { ...store.configFor("openai-compatible"), apiKey: "fixture-o" },
    false,
  );
  expect(saved()).toEqual({
    provider: "openai-compatible",
    model: "gpt-6-luna",
    keys: { anthropic: "fixture-a" },
  });
  expect(session.length).toBe(0);
  expect(store.configFor("openai-compatible").apiKey).toBe("fixture-o");
  expect(load().getSnapshot().active.apiKey).toBe("");
  expect(load().configFor("anthropic").apiKey).toBe("fixture-a");
});

it("preserves legacy and new keys when saving free or trying demo", () => {
  const { local, load, saved } = setup();
  const legacy = JSON.stringify({ provider: "anthropic", apiKey: "fixture-a" });
  local.setItem(MODEL_STORAGE_KEY, legacy);
  const store = load();
  expect(store.getSnapshot().active.apiKey).toBe("fixture-a");
  expect(local.getItem(MODEL_STORAGE_KEY)).toBe(legacy);
  store.save(
    { ...store.configFor("openai-compatible"), apiKey: "fixture-o" },
    true,
  );
  store.save({ ...store.configFor("free"), apiKey: "ignored-fixture" }, true);
  expect(saved()).toEqual({
    provider: "free",
    model: "gemma-4",
    keys: { anthropic: "fixture-a", "openai-compatible": "fixture-o" },
  });
  store.tryDemo();
  const reloaded = load();
  expect(reloaded.getSnapshot().active).toMatchObject({
    provider: "demo",
    apiKey: "",
  });
  expect(reloaded.configFor("anthropic").apiKey).toBe("fixture-a");
  expect(reloaded.configFor("openai-compatible").apiKey).toBe("fixture-o");
  reloaded.save(reloaded.configFor("demo"), false);
  expect(saved().keys).toEqual({
    anthropic: "fixture-a",
    "openai-compatible": "fixture-o",
  });
});

it("forgets one provider without changing other keys, and clears all keys and settings on request", () => {
  const { load, saved } = setup();
  const store = load();
  store.save(
    { ...store.configFor("openai-compatible"), apiKey: "fixture-o" },
    true,
  );
  store.save({ ...store.configFor("anthropic"), apiKey: "fixture-a" }, true);
  store.forgetKey("anthropic");
  expect(store.getSnapshot().active).toMatchObject({
    provider: "anthropic",
    apiKey: "",
  });
  expect(saved().keys).toEqual({ "openai-compatible": "fixture-o" });
  store.save(
    { ...store.configFor("anthropic"), apiKey: "fixture-session" },
    false,
  );
  store.tryDemo();
  store.forgetAll();
  expect(saved()).toBeNull();
  expect(store.configFor("anthropic").apiKey).toBe("");
  expect(store.configFor("openai-compatible").apiKey).toBe("");
  expect(load().getSnapshot().remembered).toEqual({});
});

it("removes a prior remembered key when saving with opt-in off", () => {
  const { load, saved } = setup();
  const store = load();
  store.save({ ...store.configFor("anthropic"), apiKey: "fixture-a" }, true);
  store.save(store.configFor("anthropic"), false);
  expect(store.getSnapshot().active.apiKey).toBe("fixture-a");
  expect(saved().keys).toEqual({});
  expect(load().getSnapshot().active.apiKey).toBe("");
});

it("shares one initialization across mounts and does not let a delayed default overwrite a saved choice", async () => {
  const { load, availability, saved } = setup();
  let resolve!: (data: { free: { available: boolean } }) => void;
  availability.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const store = load();
  const notify = vi.fn();
  const unmount = store.subscribe(notify);
  store.save(
    { ...store.configFor("anthropic"), apiKey: "fixture-session" },
    false,
  );
  expect(notify).toHaveBeenCalledOnce();
  unmount();
  const remount = vi.fn();
  store.subscribe(remount);
  resolve({ free: { available: true } });
  await vi.waitFor(() => expect(store.getSnapshot().free.available).toBe(true));
  expect(store.getSnapshot().active).toMatchObject({
    provider: "anthropic",
    apiKey: "fixture-session",
  });
  expect(saved().keys).toEqual({});
  expect(availability).toHaveBeenCalledOnce();
  expect(remount).toHaveBeenCalledOnce();
});

it("re-reads remembered keys on remount after another tab forgets one", () => {
  const { create, load, storageChanged } = setup();
  const otherTab = load();
  otherTab.save(
    { ...otherTab.configFor("anthropic"), apiKey: "fixture-a" },
    true,
  );
  const store = create(storage());
  const unmount = store.subscribe(() => {});
  expect(store.getSnapshot().active.apiKey).toBe("fixture-a");
  unmount();

  otherTab.forgetKey("anthropic");
  storageChanged(MODEL_STORAGE_KEY);
  expect(store.getSnapshot().active.apiKey).toBe("fixture-a");
  store.subscribe(() => {});

  expect(store.getSnapshot().active).toMatchObject({
    provider: "anthropic",
    apiKey: "",
  });
  expect(store.getSnapshot().remembered).toEqual({});
  expect(store.configFor("anthropic").apiKey).toBe("");
});

it("refreshes a mounted tab's keys without adopting another tab's choice or resetting drafts", () => {
  const { create, load, local, session, storageChanged } = setup();
  const otherTab = load();
  otherTab.save(
    { ...otherTab.configFor("anthropic"), apiKey: "fixture-a" },
    true,
  );
  const store = create(storage());
  const notify = vi.fn();
  store.subscribe(notify);
  const previous = store.getSnapshot();
  notify.mockClear();

  otherTab.save(
    { ...otherTab.configFor("anthropic"), apiKey: "fixture-new" },
    true,
  );
  otherTab.save(otherTab.configFor("free"));
  const write = vi.spyOn(local, "setItem");
  storageChanged("unrelated");
  storageChanged(MODEL_STORAGE_KEY, session);
  expect(store.getSnapshot()).toBe(previous);

  storageChanged(MODEL_STORAGE_KEY);
  expect(store.getSnapshot()).toMatchObject({
    active: { provider: "anthropic", apiKey: "fixture-new" },
    remembered: { anthropic: "fixture-new" },
    revision: previous.revision,
  });
  storageChanged(MODEL_STORAGE_KEY);
  expect(notify).toHaveBeenCalledOnce();
  expect(write).not.toHaveBeenCalled();
  write.mockRestore();

  otherTab.forgetKey("anthropic");
  storageChanged(MODEL_STORAGE_KEY);
  expect(store.getSnapshot().active.apiKey).toBe("");
  expect(store.getSnapshot().remembered).toEqual({});
});

it("clears remembered keys on a storage clear event without touching page-only keys", () => {
  const { create, load, local, saved, storageChanged } = setup();
  const otherTab = load();
  otherTab.save(
    { ...otherTab.configFor("anthropic"), apiKey: "fixture-a" },
    true,
  );
  const store = create(storage());
  const unmount = store.subscribe(() => {});
  store.save(
    { ...store.configFor("openai-compatible"), apiKey: "fixture-page" },
    false,
  );
  otherTab.save(
    { ...otherTab.configFor("openai-compatible"), apiKey: "fixture-o" },
    true,
  );
  const active = store.getSnapshot().active;
  storageChanged(MODEL_STORAGE_KEY);
  expect(store.getSnapshot().remembered["openai-compatible"]).toBe("fixture-o");
  expect(store.getSnapshot().active).toBe(active);

  local.clear();
  storageChanged(null);
  expect(store.getSnapshot().remembered).toEqual({});
  expect(store.configFor("anthropic").apiKey).toBe("");
  expect(store.getSnapshot().active).toBe(active);
  unmount();
  store.subscribe(() => {});
  expect(store.getSnapshot().active.apiKey).toBe("fixture-page");
  expect(saved()).toBeNull();
});

it("does not claim a failed write or forget succeeded", () => {
  const { load, local, saved } = setup();
  const store = load();
  store.save({ ...store.configFor("anthropic"), apiKey: "fixture-a" }, true);
  vi.spyOn(local, "setItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  store.save({ ...store.configFor("anthropic"), apiKey: "fixture-new" }, true);
  expect(saved().keys).toEqual({ anthropic: "fixture-a" });
  expect(store.getSnapshot()).toMatchObject({
    active: { apiKey: "fixture-new" },
    remembered: { anthropic: "fixture-a" },
    notice: expect.stringContaining("Could not save"),
  });
  store.forgetKey("anthropic");
  expect(store.getSnapshot()).toMatchObject({
    active: { apiKey: "" },
    remembered: { anthropic: "fixture-a" },
    notice: expect.stringContaining("Could not forget"),
  });
});

it("requires fresh consent for a replacement key and does not carry an old opt-in to another provider", () => {
  const { load, saved } = setup();
  const store = load();
  store.save({ ...store.configFor("anthropic"), apiKey: "fixture-a" }, true);
  const replacement = {
    ...store.configFor("anthropic"),
    apiKey: "fixture-unsaved",
  };
  // Switching modes while editing does not commit input from the form.
  store.tryDemo();
  expect(saved().keys).toEqual({ anthropic: "fixture-a" });
  store.save(store.configFor("anthropic"));
  expect(saved().keys).toEqual({ anthropic: "fixture-a" });
  store.save({ ...store.configFor("openai-compatible"), apiKey: "fixture-o" });
  expect(saved().keys).toEqual({ anthropic: "fixture-a" });
  store.save(replacement);
  expect(saved().keys).toEqual({});
  expect(store.getSnapshot().active.apiKey).toBe("fixture-unsaved");
});

it("does not silently re-store a key cleared from browser storage after initialization", () => {
  const { local, load, saved } = setup();
  const store = load();
  store.save({ ...store.configFor("anthropic"), apiKey: "fixture-a" }, true);
  local.removeItem(MODEL_STORAGE_KEY);
  store.save(store.configFor("anthropic"));
  expect(saved().keys).toEqual({});
});
