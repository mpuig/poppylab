import { createHmac } from "node:crypto";
import {
  createIdentity,
  deriveOperatorKey,
  onWorkers,
  stateDirectory,
  type OperatorKey,
} from "@poppy-lab/pap-client";
import { isLocalCompany, LOCAL_AGENT_ORIGIN } from "@poppy-lab/pap-core";
import type { JWK } from "jose";
import type { Connection } from "./run-types";
import { activeAgentRuntime } from "./runtime-snapshot";

/**
 * The agent's configured public origin for the active request (falling back
 * to `AGENT_PUBLIC_ORIGIN` or the local development origin outside a scope).
 */
export function configuredAgentOrigin(): string {
  const snapshot = activeAgentRuntime();
  const raw =
    (snapshot ? snapshot.publicOrigin : process.env.AGENT_PUBLIC_ORIGIN) ??
    LOCAL_AGENT_ORIGIN;
  const normalized = raw.replace(/\/$/, "");
  const parsed = new URL(normalized);
  if (
    parsed.origin !== normalized ||
    !["https:", "http:"].includes(parsed.protocol)
  )
    throw Error(
      "Invalid AGENT_PUBLIC_ORIGIN: use an origin without credentials, path, query or fragment",
    );
  return normalized;
}
export function agentFor(connection: Connection) {
  return isLocalCompany(new URL(connection.url).origin)
    ? LOCAL_AGENT_ORIGIN
    : configuredAgentOrigin();
}
export function clientFor(connection: Connection) {
  return `${agentFor(connection)}/agent/client.json`;
}
type IdentityKeys = { publicKey: JWK; privateKey: JWK };
const identityByRaw = new Map<string, Promise<IdentityKeys>>();
let localIdentityPromise: Promise<IdentityKeys> | undefined;
/**
 * §5.3: the Web Bot Auth operator key, derived from the identity secret so
 * a deployment needs no other secret. It is not a jwks_uri key and never
 * signs Session JWTs or assertions.
 */
const operatorBySecret = new Map<string, Promise<OperatorKey>>();
export async function operatorKey(): Promise<OperatorKey> {
  const keys = await identity();
  const secret = String(keys.privateKey.d);
  let cached = operatorBySecret.get(secret);
  if (!cached) {
    cached = deriveOperatorKey(Buffer.from(secret, "base64url"));
    if (operatorBySecret.size >= 8) operatorBySecret.clear();
    operatorBySecret.set(secret, cached);
  }
  return cached;
}

/**
 * The jwks_uri key: signs only delegations and client assertions (§4.1,
 * §5.2). A deployment sets `POPPY_IDENTITY` (a Worker secret, passed through
 * the request snapshot); otherwise a local key file is created once.
 */
export function identity(): Promise<IdentityKeys> {
  const snapshot = activeAgentRuntime();
  const raw = snapshot ? snapshot.identity : process.env.POPPY_IDENTITY;
  if (raw) {
    let cached = identityByRaw.get(raw);
    if (!cached) {
      cached = (async () => {
        const parsed = JSON.parse(raw) as {
          publicKey?: JWK;
          privateKey?: JWK;
        };
        if (
          parsed.publicKey?.kty !== "EC" ||
          "d" in parsed.publicKey ||
          !parsed.privateKey?.d
        )
          throw Error("Invalid POPPY_IDENTITY");
        return parsed as IdentityKeys;
      })();
      cached.catch(() => identityByRaw.delete(raw));
      if (identityByRaw.size >= 8) identityByRaw.clear();
      identityByRaw.set(raw, cached);
    }
    return cached;
  }
  if (onWorkers())
    return Promise.reject(Error("Set the POPPY_IDENTITY secret"));
  return (localIdentityPromise ??= (async () => {
    const { mkdir, readFile, writeFile } = await import("node:fs/promises");
    const path = await import("node:path");
    const directory = stateDirectory();
    const filename = path.join(directory, "identity.json");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    try {
      return JSON.parse(await readFile(filename, "utf8")) as IdentityKeys;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const generated = await createIdentity();
    try {
      await writeFile(filename, JSON.stringify(generated), {
        flag: "wx",
        mode: 0o600,
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      return JSON.parse(await readFile(filename, "utf8")) as typeof generated;
    }
    return generated;
  })());
}

/**
 * The visitor's User ID for one Company identifier: stable for that visitor,
 * unlinkable across Companies and visitors (§3.2), and kept nowhere.
 */
export async function userFor(
  visitor: string,
  identifier: string,
  /** Changes when the visitor resets the demo: a new person to every Company. */
  epoch?: string,
) {
  const secret = createHmac("sha256", "poppy-user-ids")
    .update(String((await identity()).privateKey.d))
    .digest();
  return `usr_${createHmac("sha256", secret)
    .update(
      `${visitor}\n${new URL(identifier).href}${epoch ? `\n${epoch}` : ""}`,
    )
    .digest("base64url")
    .slice(0, 32)}`;
}
