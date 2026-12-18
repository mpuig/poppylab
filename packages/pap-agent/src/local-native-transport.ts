import { AsyncLocalStorage } from "node:async_hooks";
import { isLocalCompany } from "@poppy-lab/pap-core";
import { allowedLocalOrigins } from "./deployment";
import { activeAgentRuntime } from "./runtime-snapshot";

const LOCAL_NATIVE_STORE = Symbol.for("poppy.papAgent.localNativeTransport");
const host = globalThis as typeof globalThis & {
  [LOCAL_NATIVE_STORE]?: AsyncLocalStorage<string>;
};
const localNativeStore = (host[LOCAL_NATIVE_STORE] ??=
  new AsyncLocalStorage<string>());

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

export function localNativeTransportOrigin(): string | undefined {
  return localNativeStore.getStore();
}

export async function withLocalNativeTransport<T>(
  origin: string,
  work: () => Promise<T>,
): Promise<T> {
  const active = localNativeTransportOrigin();
  if (!localNativeOrigin(origin) || (active !== undefined && active !== origin))
    throw new Error("Local Native transport origin is not allowed");
  return localNativeStore.run(origin, work);
}
