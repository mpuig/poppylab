import { runNative } from "./native-entry";
import type { NativeInput } from "./native-admission";
import type { Caller } from "./web";
import { apiContract, blockedApiPaths } from "./openapi-runtime";
import { openApiTools, type ApiTool } from "@poppy-lab/pap-client";
import { turnAddressed, type HeldTurn } from "./chat-turn";
import { routingNames } from "./company-names";
import { connectionAt, originOf } from "./connections";
import { currentServiceReadChoice, type NativePlan } from "./native-admission";
import {
  discoveryToolSchema,
  nativeReadDiscovery,
  nativePairDiscovery,
} from "./native-discovery";
import {
  nativeDefaultResource,
  signedReadApi,
} from "./native-default-resource";
import type { Connection } from "./run-types";
import { scopeLossSignal } from "./scope-loss";
import {
  observation,
  rememberEvidence,
  rememberPair,
  safeStructuredOutput,
} from "./native-evidence";
import {
  projectMeasure,
  projectionRef,
  type Projection,
} from "./native-projection";
import { grounding } from "./native-grounding";
import { watchNativeReadReset, type Held } from "./runs";
import { boundHistory } from "./session-memory";
import { recordOwnTurn, recordOwnTold } from "./transcript";

// Local fixtures only. No default dispatcher, network fallback or public flag.
// The signed rehearsal replaces the response map, never the inspected spec.
export type OfflineDispatch = (
  url: string,
  request: Readonly<{
    method: "GET";
    headers: Readonly<Record<string, string>>;
    signal: AbortSignal;
  }>,
  beforeSend: () => void,
) => Promise<unknown>;
export type SignedRehearsal = {
  /** Host-inspected OpenAPI URL, required when an origin declares more than one. */
  specUrls?: ReadonlyMap<string, string>;
  prepare: (input: {
    connection: Connection;
    target: { apiBase: string; url: string; scopes: readonly string[] };
    signal: AbortSignal;
    current: () => boolean;
    retainCheck: (check: () => void) => void;
    dispatch: OfflineDispatch;
  }) => (
    url: string,
    method: string,
    body: unknown,
    scopes: readonly string[],
  ) => Promise<unknown>;
  measures: ReadonlyMap<
    string,
    Projection | Readonly<{ field: string; unit: string }>
  >;
  dispatch: OfflineDispatch;
  signal: AbortSignal;
};
export type SyntheticReads = ReadonlyMap<
  string,
  { json: string; account?: string }
> & { readonly signed?: SignedRehearsal };
export function rehearseRead(
  input: NativeInput,
  caller: Caller,
  fixtures?: SyntheticReads,
) {
  if (!process.env.VITEST) throw Error("Test fixture only");
  return runNative(input, caller, {
    channel: "local",
    ...(fixtures
      ? {
          rehearsal: {
            signed: !!fixtures.signed,
            frame: (turn, held, plan) =>
              serviceReadFrame(turn, held, plan, fixtures),
          },
        }
      : {}),
  });
}

type Plan = Extract<NativePlan, { kind: "serviceRead" }>;

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const operationMethod = /^(get|put|post|delete|options|head|patch|trace)$/;
const parameterlessWithoutOverrides = (item: Record<string, unknown>) =>
  !Object.hasOwn(item, "$ref") &&
  !Object.hasOwn(item, "servers") &&
  (item.parameters === undefined ||
    (Array.isArray(item.parameters) && item.parameters.length === 0));

function signedReadUrl(spec: unknown, origin: string, operation: string) {
  if (!record(spec) || !record(spec.paths) || !Array.isArray(spec.servers))
    return;
  const [server] = spec.servers;
  if (spec.servers.length !== 1 || !record(server) || server.url !== origin)
    return;

  // Scan the entire byte-bounded contract, not the tool generator's first
  // 64 paths or just the two HTTP methods it supports.
  const ids = new Set<string>();
  const paths = Object.entries(spec.paths);
  let selected: string | undefined;
  for (const [path, item] of paths) {
    if (!path.startsWith("/") || !record(item)) continue;
    for (const [method, op] of Object.entries(item)) {
      if (!operationMethod.test(method) || !record(op)) continue;
      const id = op.operationId;
      if (typeof id !== "string") continue;
      if (ids.has(id)) return;
      ids.add(id);
      if (id !== operation) continue;
      if (
        method !== "get" ||
        !parameterlessWithoutOverrides(item) ||
        !parameterlessWithoutOverrides(op)
      )
        return;
      selected = origin + path;
    }
  }
  if (
    !selected ||
    new URL(selected).href !== selected ||
    paths.some(([path]) => {
      const candidate = origin + path;
      return (
        path.startsWith("/") &&
        candidate !== selected &&
        new URL(candidate).href === selected
      );
    })
  )
    return;
  return selected;
}

export function serviceReadFrame(
  turn: HeldTurn,
  held: Held,
  plan: Plan,
  fixtures: SyntheticReads,
) {
  const { run } = held;
  const signed = fixtures.signed;
  const reset = new AbortController();
  const signal =
    signed &&
    AbortSignal.any([
      signed.signal,
      scopeLossSignal(run),
      reset.signal,
      AbortSignal.timeout(120_000),
    ]);
  const checks: (() => void)[] = [];
  const frame = (plan.pair ? nativePairDiscovery : nativeReadDiscovery)(
    held,
    new Map(
      [...plan.choices].map(([origin, { aside }]) => [origin, aside.operation]),
    ),
  );
  const names = routingNames(turn.asked, turnAddressed(turn, []).companies());
  const choices = [...plan.choices.values()];
  const current = () =>
    !signal?.aborted &&
    frame.current() &&
    choices.every((choice) =>
      currentServiceReadChoice(choice, held, turn.asked),
    );
  let proposed: string[] | undefined;
  let phase: "open" | "sealed" | "spent" = "open";
  const read: ApiTool = {
    description: plan.pair
      ? "Stage both authorized reads together using the two listed refs, only if both were requested. Execution is deferred until after the model returns."
      : "Stage one authorized read using a listed ref. No arguments other than ref. Execution is deferred until after the model returns.",
    schema: plan.pair
      ? discoveryToolSchema({
          refs: {
            type: "array",
            items: { type: "string" },
            minItems: 2,
            maxItems: 2,
          },
        })
      : discoveryToolSchema({ ref: { type: "string" } }),
    execute: async (input) => {
      if (phase !== "open") return { staged: false };
      // A second attempt before sealing invalidates the first claim. Once
      // sealed, late SDK callbacks cannot change what the host will resolve.
      const claim = frame.claim(input);
      proposed = typeof claim === "string" ? [claim] : claim;
      return { staged: !!proposed };
    },
  };
  async function prepare(origin: string) {
    const choice = plan.choices.get(origin);
    const at = connectionAt(run, origin);
    const apis = at?.company?.document.apis;
    const api = signed
      ? signedReadApi(apis, signed.specUrls?.get(origin))
      : apis?.length === 1
        ? apis[0]
        : undefined;
    if (
      !choice ||
      !at?.company ||
      api?.type !== "openapi" ||
      !origin.endsWith(".example") ||
      !origin.startsWith("https://") ||
      new URL(api.url).origin !== origin ||
      new URL(api.url).href !== api.url ||
      /[?#]/.test(api.url) ||
      !api.url.startsWith(origin + "/")
    )
      return;
    const descriptor = signed?.measures.get(origin);
    if (signed && (!descriptor || !safeStructuredOutput(descriptor))) return;
    const expected = descriptor && structuredClone(descriptor);
    const projection = expected && "path" in expected ? expected : undefined;
    const { operation, contract } = choice.aside;
    const sourceRef =
      projection && (await projectionRef(at, operation, contract, projection));
    if ((projection || plan.pair) && !sourceRef) return;
    if (!current()) return;
    const source = fixtures.get(api.url);
    if (
      !source ||
      source.account !== undefined ||
      Buffer.byteLength(source.json) > 256000
    )
      return;
    const spec: unknown = JSON.parse(source.json);
    if (!current() || apiContract(api.url, spec) !== contract) return;
    const declaredUrl = signed && signedReadUrl(spec, origin, operation);
    if (signed && !declaredUrl) return;
    const tools = openApiTools(spec, api.url, {
      allowProposals: false,
      blockedPaths: blockedApiPaths(at.company),
      trace: () => {},
      request: async (url, method, body, scopes) => {
        const target = new URL(url);
        const granted = new Set(at.scopes?.split(/\s+/));
        if (
          method !== "GET" ||
          body !== undefined ||
          target.origin !== origin ||
          target.search ||
          target.hash ||
          target.username ||
          target.password ||
          !scopes.length ||
          !scopes.every((s) => s && granted.has(s)) ||
          !current()
        )
          return;
        if (signed && signal) {
          const eligible = () =>
            url === declaredUrl &&
            current() &&
            nativeDefaultResource(at, origin, url, api.url);
          if (!eligible()) return;
          const send = signed.prepare({
            connection: at,
            target: { apiBase: origin, url, scopes },
            signal,
            current: eligible,
            retainCheck: (check) => {
              checks.push(check);
            },
            dispatch: async (endpoint, init, beforeSend) => {
              if (
                !eligible() ||
                !(await frame.checkpoint(origin)) ||
                !eligible()
              )
                return;
              for (const check of checks) check();
              // Even an uncooperative fixture cannot keep the frame open after
              // cancellation. The grant retires the hook when this race ends.
              let stop!: () => void;
              const promise = new Promise<void>((resolve) => {
                stop = resolve;
              });
              signal.addEventListener("abort", stop, { once: true });
              try {
                return await Promise.race([
                  promise,
                  signed.dispatch(endpoint, init, () => {
                    // A prior grant can lapse while this dispatch waits.
                    for (const check of checks) check();
                    beforeSend();
                  }),
                ]);
              } finally {
                signal.removeEventListener("abort", stop);
              }
            },
          });
          const result = await send(url, method, body, scopes);
          if (!eligible()) return;
          if (projection) return projectMeasure(result, projection);
          return safeStructuredOutput(result) ? result : undefined;
        }
        const response = fixtures.get(url);
        if (
          !response ||
          response.account !== at.companyAccount ||
          Buffer.byteLength(response.json) > 16000
        )
          return;
        return JSON.parse(response.json) as unknown;
      },
    });
    const tool = tools[operation];
    if (!tool?.readOnly || Object.keys(tool.schema.properties ?? {}).length)
      return;
    return async () => {
      const output: unknown = await tool.execute({});
      if (!current()) return;
      const fact = observation(operation, output);
      if (!fact?.measure) return;
      if (
        expected &&
        (fact.measure.kind !== "unit" ||
          fact.measure.field !== expected.field ||
          fact.measure.unit !== expected.unit)
      )
        return;
      const results = [{ tool: operation, output }];
      const text = grounding(run, turn.asked).render(
        String(fact.values[0]),
        [],
        {
          origin,
          results,
        },
      );
      if (
        !text.includes(
          `${fact.measure.field}: ${fact.values[0]} ${fact.measure.unit}`,
        )
      )
        return;
      return { text, at, results, sourceRef, fact };
    };
  }
  return {
    metadata: {
      list_services: frame.list,
      [plan.pair ? "read_services" : "read_service"]: read,
    },
    close() {
      if (phase === "open") phase = "sealed";
      frame.close();
    },
    async answer() {
      if (phase !== "sealed") return;
      phase = "spent";
      const unwatch =
        signed && run.visitor
          ? watchNativeReadReset(run.visitor, reset)
          : undefined;
      const completed = [];
      try {
        const origins = proposed;
        if (
          !origins ||
          names.conflict ||
          names.matches.some((c) => !origins.includes(originOf(c)))
        )
          return;
        const pending = [];
        for (const origin of origins) {
          const execute = await prepare(origin);
          if (!execute) return;
          pending.push(execute);
        }
        for (const execute of pending) {
          if (!current()) return;
          const result = await execute();
          if (!result || !current()) return;
          completed.push(result);
          if (signed && checks.length !== completed.length) return;
          for (const check of checks) check();
        }
      } catch {
        return;
      } finally {
        unwatch?.();
      }
      if (plan.pair) {
        const text = completed.map((r) => r.text).join("\n");
        recordOwnTurn(run, undefined, turn.asked, text, {
          turn: completed.map((r) => r.at),
        });
        rememberPair(run, completed);
        boundHistory(run);
        return text;
      }
      const result = completed[0]!;
      const { text, at, results } = result;
      recordOwnTold(run, at, [originOf(at)], turn.asked, text);
      rememberEvidence(run, at, results, result.sourceRef);
      boundHistory(run);
      return text;
    },
  };
}
