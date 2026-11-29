/**
 * Where this Poppy runs and what it may do. Local development keeps the old
 * behaviour; a public deployment (`POPPY_PUBLIC=true`, HTTPS
 * `AGENT_PUBLIC_ORIGIN`) serves anyone who brings their own model key, with
 * per-visitor state and rate limits.
 */
import { isLocalCompany, LOCAL_COMPANY_ORIGINS } from "@poppy-lab/pap-core";
import { isSandbox } from "./company-policy";
import {
  activeAgentRuntime,
  configureAgentRuntime,
  isHttpsOrigin,
  parseAccountOrigins,
  runWithAgentRuntime,
  withAgentRuntime,
  type AgentRuntimeConfig,
  type CompanyCatalogEntry,
  type FreeModelRuntimeConfig,
} from "./runtime-config";

export {
  configureAgentRuntime,
  isHttpsOrigin,
  runWithAgentRuntime,
  withAgentRuntime,
  type AgentRuntimeConfig,
  type CompanyCatalogEntry,
  type FreeModelRuntimeConfig,
};

/** Local development Company origins allowed for the active request. */
export function allowedLocalOrigins(): readonly string[] {
  const snapshot = activeAgentRuntime();
  if (snapshot) return snapshot.localOrigins;
  return process.env.NODE_ENV === "development" &&
    process.env.PAP_ALLOW_PRIVATE_NETWORK === "true"
    ? [...LOCAL_COMPANY_ORIGINS]
    : [];
}

/** Configured public origin for the active request, if any. */
export function configuredPublicOrigin(): string | undefined {
  const snapshot = activeAgentRuntime();
  if (snapshot) return snapshot.publicOrigin;
  return process.env.AGENT_PUBLIC_ORIGIN;
}

/** Public mode needs an HTTPS identity; it never trusts a plain-HTTP one. */
export const publicMode = () => {
  const snapshot = activeAgentRuntime();
  if (snapshot) return snapshot.publicMode;
  return (
    process.env.POPPY_PUBLIC === "true" &&
    isHttpsOrigin(process.env.AGENT_PUBLIC_ORIGIN)
  );
};
export const serving = () => {
  const snapshot = activeAgentRuntime();
  if (snapshot) return snapshot.serving;
  return process.env.NODE_ENV === "development" || publicMode();
};

/** Exact HTTPS origins of test Companies trusted for sign-in and proposals. */
export function accountOrigins(): string[] {
  const snapshot = activeAgentRuntime();
  if (snapshot) return [...snapshot.accountOrigins];
  return parseAccountOrigins(process.env.PAP_ACCOUNT_ORIGINS);
}
/** Companies this Poppy may sign in to. */
export const isAccountCompany = (origin: string) =>
  isSandbox(origin) ||
  (isLocalCompany(origin) && allowedLocalOrigins().includes(origin)) ||
  accountOrigins().includes(origin);
/** Companies whose proposals may become approval cards (still Operations v3 only). */
export const proposalsAllowed = (origin: string) =>
  isSandbox(origin) ||
  (isLocalCompany(origin) && allowedLocalOrigins().includes(origin)) ||
  accountOrigins().includes(origin);
