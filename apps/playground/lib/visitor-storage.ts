/**
 * Where the playground keeps conversations on Workers: one Durable Object
 * per visitor (and per budget bucket, `worker/visitor.ts`), every value
 * sealed with the POPPY_STATE_KEY secret before it leaves the isolate. The
 * agent's core defines the store (`Backend`); this is the playground's.
 * Agent accounts are kept the same way in objects of their own
 * (`accountStorage`), which outlive a visitor's. The Worker's other
 * binding the core uses, Workers AI for the free model, is read here too.
 */
import { getCloudflareContext } from "@opennextjs/cloudflare";
import type { WorkersAiBinding } from "@poppy-lab/llm-adapters/server";
import type { Backend, PutGuard, Versioned } from "@poppy-lab/pap-agent/runs";
import { importStateKey, sealedBackend } from "@poppy-lab/pap-agent/sealed";

/** The visitor Durable Object's RPC surface (`worker/visitor.ts`). */
type VisitorObject = {
  getEntry(key: string): Promise<Versioned | undefined>;
  putEntry(
    key: string,
    value: unknown,
    expected: number | null,
    expires?: number,
    guard?: PutGuard,
  ): Promise<boolean>;
  putCheckpoint: VisitorObject["putEntry"];
  removeEntry(key: string, expected?: number): Promise<boolean>;
  listEntries(prefix: string): Promise<Array<[string, Versioned]>>;
  count(key: string, windowMs: number): Promise<number>;
};
type Namespace = {
  idFromName(name: string): unknown;
  get(id: unknown): VisitorObject;
};

const env = () => getCloudflareContext().env as Record<string, unknown>;
const stateKeyCache = new Map<string, Promise<CryptoKey>>();

function cachedStateKey(secret: string | undefined): Promise<CryptoKey> {
  if (!secret) return importStateKey(undefined);
  let cached = stateKeyCache.get(secret);
  if (!cached) {
    cached = importStateKey(secret);
    cached.catch(() => stateKeyCache.delete(secret));
    if (stateKeyCache.size >= 4) stateKeyCache.clear();
    stateKeyCache.set(secret, cached);
  }
  return cached;
}

/** Reads Cloudflare Worker bindings for the active request. */
export function cloudflareEnv(): Record<string, unknown> {
  return env();
}

function durableStorage(binding: string): Backend {
  const bindings = env();
  const stub = (bucket: string) => {
    const ns = bindings[binding] as Namespace;
    return ns.get(ns.idFromName(bucket));
  };
  const key = cachedStateKey(
    typeof bindings.POPPY_STATE_KEY === "string"
      ? bindings.POPPY_STATE_KEY
      : undefined,
  );
  key.catch(() => {});
  return sealedBackend(plainDurableBackend(stub), key);
}
export const visitorStorage = () => durableStorage("POPPY_VISITORS");
export const accountStorage = () => durableStorage("POPPY_ACCOUNTS");
/** The free model's Workers AI binding (`[ai]` in wrangler.toml). */
export const workersAi = () => {
  try {
    return env().AI as WorkersAiBinding | undefined;
  } catch {
    return undefined;
  }
};
/**
 * The visitor objects as a `Backend`, before sealing. Each call is an RPC,
 * so what is written and what is read cross as copies. An object writes a
 * value whole or not at all: a Durable Object commits the writes of one
 * call together (the value and its alarm), and `putEntry` sets the alarm
 * before the value, so even a write that fails alone leaves the value as
 * it was. The contract holds as it is (`visitor-storage.test.ts`).
 */
export function plainDurableBackend(
  stub: (visitor: string) => VisitorObject,
): Backend {
  return {
    atomicAuthority: true,
    get: (visitor, key) => stub(visitor).getEntry(key),
    put: (visitor, key, value, expected, expires, guard) =>
      guard?.authority?.replace === undefined
        ? stub(visitor).putEntry(key, value, expected, expires, guard)
        : stub(visitor).putCheckpoint(key, value, expected, expires, guard),
    remove: (visitor, key, expected) =>
      stub(visitor).removeEntry(key, expected),
    list: (visitor, prefix) => stub(visitor).listEntries(prefix),
    count: (visitor, key, windowMs) => stub(visitor).count(key, windowMs),
  };
}
