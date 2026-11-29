/**
 * The stores of conversations this package has, each held to the `Backend`
 * contract: in memory, Node's with its encrypted file, and each sealed.
 */
import { backendContract, type ContractStore } from "./backend-contract";
import { memoryBackend, nodeBackend, snapshotRows } from "./runs";
import { importStateKey, sealedBackend } from "./sealed";

const stateKey = importStateKey(Buffer.alloc(32, 7).toString("base64url"));

/** Node's store, over a file whose next save can be made to fail. */
function nodeStore(): ContractStore & { saved: () => unknown } {
  let fail = false;
  let saved: unknown = [];
  const file = {
    value: [] as ReturnType<typeof snapshotRows>,
    save() {
      if (fail) {
        fail = false;
        throw new Error("disk full");
      }
      saved = structuredClone(file.value);
    },
  };
  return {
    backend: nodeBackend(file),
    failNextWrite: () => (fail = true),
    saved: () => saved,
  };
}
const sealed = (store: ContractStore): ContractStore => ({
  ...store,
  backend: sealedBackend(store.backend, stateKey),
});

backendContract("the memory store", () => ({ backend: memoryBackend() }));
backendContract("Node's store", nodeStore);
backendContract("the sealed memory store", () =>
  sealed({ backend: memoryBackend() }),
);
backendContract("the sealed Node store", () => sealed(nodeStore()));
