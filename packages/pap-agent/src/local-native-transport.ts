import { AsyncLocalStorage } from "node:async_hooks";
import { isLocalCompany } from "@poppy-lab/pap-core";
import { allowedLocalOrigins } from "./deployment";
import { activeAgentRuntime } from "./runtime-snapshot";

const LOCAL_NATIVE_STORE = Symbol.for("poppy.papAgent.localNativeTransport");
const host = globalThis as typeof globalThis & {
  [LOCAL_NATIVE_STORE]?: AsyncLocalStorage<ReadonlySet<string>>;
};
const localNativeStore = (host[LOCAL_NATIVE_STORE] ??= new AsyncLocalStorage<
  ReadonlySet<string>
>());

export function localNativeOrigin(origin: string): boolean {
  const runtime = activeAgentRuntime();
  return (
    (runtime?.nodeEnv ?? process.env.NODE_ENV) === "development" &&
    process.env.POPPY_PUBLIC !== "true" &&
    !runtime?.publicFlag &&
    isLocalCompany(origin) &&
    allowedLocalOrigins().includes(origin)
  );
}

export function hasLocalNativeTransport(): boolean {
  return localNativeStore.getStore() !== undefined;
}

export function isLocalNativeTransportOrigin(origin: string): boolean {
  return localNativeStore.getStore()?.has(origin) ?? false;
}

export function localNativeTransportOrigin(): string | undefined {
  const active = localNativeStore.getStore();
  if (!active || active.size !== 1) return undefined;
  return active.values().next().value;
}

export async function withLocalNativeTransport<T>(
  origins: string | readonly string[],
  work: () => Promise<T>,
): Promise<T> {
  const list = typeof origins === "string" ? [origins] : origins;
  if (!Array.isArray(list) || list.length === 0)
    throw new Error("Local Native transport origin is not allowed");
  const active = localNativeStore.getStore();
  const next = new Set<string>();
  for (const origin of list) {
    if (
      typeof origin !== "string" ||
      !localNativeOrigin(origin) ||
      next.has(origin) ||
      (active !== undefined && !active.has(origin))
    )
      throw new Error("Local Native transport origin is not allowed");
    next.add(origin);
  }
  const scoped: ReadonlySet<string> = next;
  return localNativeStore.run(scoped, work);
}
