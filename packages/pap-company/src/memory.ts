import {
  emptyState,
  type CompanyState,
  type InitializableState,
  type Store,
} from "./gateway.ts";
/** In-memory store for tests. */
export const memoryStore = <
  State extends InitializableState<State> = CompanyState,
>(): Store<State> & {
  saves: number;
} => {
  const store = {
    value: emptyState<State>(),
    saves: 0,
    save() {
      store.saves++;
    },
  };
  return store;
};
/**
 * For tests of a restart: each call returns a store holding what the last
 * save wrote, and nothing a request left only in memory, as a Durable Object
 * that was dropped from memory loads it.
 */
export const restartingStore = <
  State extends InitializableState<State> = CompanyState,
>() => {
  let saved = emptyState<State>();
  return (): Store<State> => {
    const store = {
      value: structuredClone(saved),
      save() {
        saved = structuredClone(store.value);
      },
    };
    return store;
  };
};
