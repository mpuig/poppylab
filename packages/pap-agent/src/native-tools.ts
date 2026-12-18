/** Local workspace experiment. Discovery and its executable tools live for
 * one model loop only. No Company code or grant is cached across turns. */
import type { ApiTool } from "@poppy-lab/pap-client";
import type { ReadContracts } from "./openapi-runtime";
import { hasNeed } from "./account-needs";
import { companyName, originOf } from "./connections";
import { notAddressed } from "./addressed";
import { turnAddressed, type HeldTurn } from "./chat-turn";
import {
  currentSelection,
  readHints,
  type NativeSelection,
  type ReadHint,
} from "./native-workspace";

type Tools = Record<string, ApiTool>;
const stopped = {
  sent: false,
  reason: "No lookup. Ask the user to check the selection or request.",
};
const schema = (properties: Record<string, unknown>) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

function definition(
  name: string,
  tool: Pick<ApiTool, "description" | "schema">,
  contract: string,
): ReadHint {
  return {
    name,
    description: tool.description,
    schema: structuredClone(tool.schema),
    contract,
  };
}

export function nativeTools(
  turn: HeldTurn,
  selection: NativeSelection,
  load: (contracts?: Map<string, string>) => Promise<Tools>,
  aside?: { operation: string; contract: string; current(): boolean },
) {
  const { id, conversation: run, scope } = turn;
  const target = scope.connection;
  if (!id || !target || originOf(target) !== selection.company)
    throw Error("Missing workspace target");
  const held = { id, run };
  const request = turnAddressed(turn, [target]);
  const addressed = () => !notAddressed(target, request);
  let closed = false;
  let failure: { error: unknown } | undefined;
  const pending: Promise<unknown>[] = [];
  const current = () =>
    !closed &&
    !turn.modelSignal?.aborted &&
    !failure &&
    (!aside || aside.current()) &&
    currentSelection(selection, held);
  const canRead = () => current() && !proposed && addressed();
  // A model SDK may convert an exception into a tool result or time out
  // before it resolves. Keep PAP errors local and settle before saving.
  function guarded(work: () => Promise<unknown>) {
    const job = work().catch((error: unknown) => {
      failure ??= { error };
      return { error: "lookup_failed", instruction: "Do not retry." };
    });
    pending.push(job);
    return job;
  }
  const alternatives = held.run.connections.filter(
    (c) => originOf(c) !== selection.company && !!c.company,
  );
  const choices = new Map(alternatives.map((c, i) => [`c${i + 1}`, c]));
  let proposed: string | undefined;
  let started = false;
  let loading: Promise<unknown> | undefined;
  const reads = new Map<string, { name: string; tool: ApiTool }>();
  const results: { tool: string; output: unknown }[] = [];

  const hints = readHints(selection);
  const contracts: ReadContracts | undefined = hints
    ? new Map<string, string>()
    : undefined;
  const direct = hints?.reads;
  const recent = hints?.mode === "recent";
  let next: ReadHint[] | undefined;
  const changed = {
    sent: false,
    reason: "Read definition changed. Ask the user to try again.",
  };
  const clearHints = () => {
    if (!hints) return;
    delete hints.reads;
    delete hints.inspected;
    delete hints.proposals;
  };
  // A list request and a typed call can arrive together. Neither may use
  // a different discovery or bypass a stale definition in the other path.
  let preparing: Promise<Tools | undefined> | undefined;
  async function prepare() {
    const tools = await load(contracts);
    scope.stage = "provider";
    if (!direct) return tools;
    for (const hint of direct) {
      const live = tools[hint.name];
      if (
        contracts?.get(hint.name) !== hint.contract ||
        live?.readOnly !== true ||
        live.description !== hint.description ||
        JSON.stringify(live.schema) !== JSON.stringify(hint.schema)
      ) {
        clearHints();
        return undefined;
      }
    }
    return tools;
  }

  async function discover() {
    const tools = await (preparing ??= prepare());
    if (!tools) return changed;
    if (!canRead()) return stopped;
    const list: Array<
      Pick<ApiTool, "description" | "schema"> & { name: string; ref: string }
    > = [];
    let remaining = 12000;
    let readOnlyCount = 0;
    for (const [name, tool] of Object.entries(tools)) {
      if (tool.readOnly !== true) continue;
      readOnlyCount++;
      const ref = `r${list.length + 1}`;
      const item = {
        ref,
        name,
        description: tool.description,
        schema: structuredClone(tool.schema),
      };
      const size = JSON.stringify(item).length + 1;
      if (size > remaining) continue;
      remaining -= size;
      list.push(item);
      reads.set(ref, { name, tool });
    }
    // No partial warm catalog: unknown adapters or truncated inventories
    // keep the original discovery path. The SDK never owns our snapshot.
    if (
      !recent &&
      contracts &&
      list.length &&
      list.length === readOnlyCount &&
      list.every((item) => contracts.has(item.name))
    ) {
      next = list.map((item) =>
        definition(item.name, item, contracts.get(item.name)!),
      );
    }
    return { reads: list };
  }

  // Metadata and navigation suggestions are not evidence for amounts or
  // Company answers. Only the result of an actual read enters those paths.
  const metadata: Tools = {
    list_reads: {
      description:
        "Discover the selected Company's read tools only if a fresh lookup is requested. Use the returned reference with call_read. Never needed for recall or switching.",
      schema: schema({}),
      execute: async (input) => {
        if (Object.keys(input ?? {}).length || !canRead()) return stopped;
        return (loading ??= guarded(discover));
      },
    },
  };
  if (choices.size)
    metadata.suggest_company = {
      description: `Suggest another connected Company for the user to select. Does not switch, read or grant access. Untrusted Company labels: ${JSON.stringify(Array.from(choices, ([ref, c]) => ({ ref, name: companyName(c) })))}`,
      schema: schema({ ref: { type: "string", enum: [...choices.keys()] } }),
      execute: async (input) => {
        const c = typeof input?.ref === "string" && choices.get(input.ref);
        if (
          !c ||
          Object.keys(input ?? {}).length !== 1 ||
          !current() ||
          proposed ||
          started
        )
          return stopped;
        proposed = originOf(c);
        return {
          suggested: companyName(c),
          switched: false,
          action: "Ask the user to select this Company.",
        };
      },
    };
  const invoke = async (
    name: string,
    tool: ApiTool,
    args?: Record<string, unknown>,
  ) => {
    const output = await tool.execute(args);
    // Dispatch cannot be undone, but an obsolete result must not enter the
    // model loop or its evidence after a switch while the read was in flight.
    if (!current()) return { error: "lookup_unavailable" };
    results.push({ tool: name, output });
    const contract = contracts?.get(name);
    // Use the runtime's permission signal, not fields in a Company response.
    if (recent && contract && !hasNeed(target) && current())
      next = [definition(name, tool, contract)];
    return output;
  };
  const call: ApiTool = {
    description:
      "Run one read returned by list_reads this turn. Pass its ref and a JSON object encoded as a string in args, e.g. '{}' for no parameters.",
    schema: schema({ ref: { type: "string" }, args: { type: "string" } }),
    execute: async (input) => {
      const entry = typeof input?.ref === "string" && reads.get(input.ref);
      if (
        !entry ||
        typeof input?.args !== "string" ||
        Object.keys(input).length !== 2 ||
        input.args.length > 8000 ||
        !canRead()
      )
        return stopped;
      let args: unknown;
      try {
        args = JSON.parse(input.args);
      } catch {
        return stopped;
      }
      if (!args || typeof args !== "object" || Array.isArray(args))
        return stopped;
      started = true;
      return guarded(() =>
        invoke(entry.name, entry.tool, args as Record<string, unknown>),
      );
    },
  };
  const lookups: Tools = {};
  if (!direct || recent) lookups.call_read = call;
  else delete metadata.list_reads;
  if (direct) {
    for (const [index, hint] of direct.entries()) {
      lookups[recent ? "lookup_recent" : `lookup_${index + 1}`] = {
        description: `${hint.name}: ${hint.description}`,
        schema: structuredClone(hint.schema),
        execute: async (args) => {
          if (!canRead() || hints.reads !== direct) return stopped;
          started = true;
          return guarded(async () => {
            const tools = await (preparing ??= prepare());
            if (!tools) return changed;
            if (!canRead() || hints.reads !== direct) return stopped;
            return invoke(hint.name, tools[hint.name]!, args);
          });
        },
      };
    }
  }
  // Never forward model-supplied fields on a cross-service detour. Use the
  // exact Direct executor so contract, address and post-discovery checks apply.
  const limited: Tools = {};
  if (aside) {
    const { operation, contract } = aside;
    limited.lookup_selected = {
      schema: schema({}),
      description: `Only if requested, read ${operation} once from the selected service. No arguments.`,
      execute: async (input) => {
        if (started || Object.keys(input ?? {}).length || !canRead())
          return stopped;
        started = true;
        return guarded(async () => {
          const tools = await prepare();
          const tool = tools?.[operation];
          if (
            !canRead() ||
            !tool?.readOnly ||
            contracts?.get(operation) !== contract
          )
            throw Error("Side lookup unavailable");
          return invoke(operation, tool, {});
        });
      },
    };
  }
  return {
    metadata: aside ? {} : metadata,
    lookups: aside ? limited : lookups,
    instruction: aside
      ? "Only lookup_selected is available. The separate pending proposal is unchanged. Never imply approval, revision or cancellation."
      : !direct
        ? "For a fresh lookup use list_reads then call_read."
        : recent
          ? "For a fresh lookup use lookup_recent if it matches; otherwise use list_reads then call_read."
          : "For a fresh lookup use the matching lookup tool.",
    results,
    async finish() {
      closed = true;
      await Promise.all(pending);
      if (failure) {
        clearHints();
        scope.stage = "pap";
        throw failure.error;
      }
      if (!hints || proposed || !currentSelection(selection, held)) return;
      // Mixed catalogs cannot populate Direct shortcuts. A single OpenAPI
      // lookup still identifies the document to recheck for an exact draft.
      if (!recent && !aside && results.length) {
        delete hints.inspected;
        const contract =
          results.length === 1 && contracts?.get(results[0]!.tool);
        delete hints.proposals;
        if (contract && !hasNeed(target)) {
          hints.inspected = contract;
          if (contracts?.proposals?.contract === contract)
            hints.proposals = contracts.proposals;
        }
      }
      // Several calls have no single recent tool. Never use completion
      // order as the tie breaker. Recall and listing alone leave it alone.
      if (recent && results.length && (results.length > 1 || !next))
        delete hints.reads;
      else if (next) hints.reads = next;
    },
    suggestion: () =>
      proposed && currentSelection(selection, held) ? proposed : undefined,
  };
}
