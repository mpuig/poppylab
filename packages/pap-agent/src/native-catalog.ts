import { randomUUID } from "node:crypto";
import type { HeldTurn } from "./chat-turn";
import type { CatalogCompany } from "./company-catalog";
import { nameKey } from "./company-names";
import { localNativeOrigin } from "./local-native-transport";
import { catalogServiceSuggestions } from "./native-discovery";

function emptyLease(turn: HeldTurn): (() => boolean) | undefined {
  const approval = turn.approval;
  if (!approval) return;
  const { held, visitor } = approval;
  const { id, version, run, lockId } = held;
  const {
    connections,
    epoch,
    expires,
    busyUntil,
    memoryGeneration,
    selectionGeneration,
  } = run;
  if (
    !id ||
    !lockId ||
    !visitor ||
    busyUntil === undefined ||
    connections.length
  )
    return;
  const created = Date.now();
  const current = () => {
    const now = Date.now();
    return (
      turn.approval === approval &&
      approval.held === held &&
      approval.visitor === visitor &&
      turn.id === id &&
      turn.conversation === run &&
      held.id === id &&
      held.run === run &&
      held.version === version &&
      held.lockId === lockId &&
      run.lockId === lockId &&
      run.busy &&
      !run.archived &&
      run.visitor === visitor &&
      run.epoch === epoch &&
      run.memoryGeneration === memoryGeneration &&
      run.selectionGeneration === selectionGeneration &&
      run.connections === connections &&
      connections.length === 0 &&
      run.expires === expires &&
      run.busyUntil === busyUntil &&
      now >= created &&
      now < expires &&
      now < busyUntil &&
      !turn.modelSignal?.aborted
    );
  };
  return current() ? current : undefined;
}

/** A local deployment catalog, not Company discovery or authority to connect. */
export function nativeCatalog(turn: HeldTurn) {
  const lease = emptyLease(turn);
  const catalog = turn.catalog;
  const companies = catalog.filter(({ url }) => localNativeOrigin(url));
  const names = companies.map(({ name }) => nameKey(name));
  const unambiguous =
    names.every(Boolean) &&
    new Set(names).size === companies.length &&
    new Set(companies.map(({ url }) => url)).size === companies.length;
  const current = () => {
    if (!lease?.() || turn.catalog !== catalog || !unambiguous) return false;
    const eligible = catalog.filter(({ url }) => localNativeOrigin(url));
    return (
      eligible.length === companies.length &&
      eligible.every((company, i) => company === companies[i])
    );
  };

  const choices = new Map<string, CatalogCompany>();
  return catalogServiceSuggestions(
    current,
    () =>
      companies.map((company) => {
        const ref = randomUUID();
        choices.set(ref, company);
        return { ref, name: company.name, origin: company.url };
      }),
    choices,
  );
}
