import { apiContract, blockedApiPaths } from "./openapi-runtime";
import { openApiTools, type ApiTool } from "@poppy-lab/pap-client";
import { turnAddressed, type HeldTurn } from "./chat-turn";
import { routingNames } from "./company-names";
import { connectionAt, originOf } from "./connections";
import { currentServiceReadChoice, type NativePlan } from "./native-admission";
import { nativeReadDiscovery } from "./native-discovery";
import { nativeDefaultResource } from "./native-default-resource";
import {
  nativeReadGrant,
  type SyntheticReadIssuance,
} from "./native-read-grant-fixture";
import { scopeLossSignal } from "./scope-loss";
import { observation, rememberEvidence } from "./native-evidence";
import { grounding } from "./native-grounding";
import type { Held } from "./runs";
import { boundHistory } from "./session-memory";
import { recordOwnTold } from "./transcript";

// Local fixtures only. No default dispatcher, network fallback or public flag.
// The signed rehearsal replaces the response map, never the inspected spec.
type Grant = Parameters<typeof nativeReadGrant>[0];
export type SignedRehearsal = {
  issuance: ReadonlyMap<string, SyntheticReadIssuance>;
  operator: Grant["operator"];
  dispatch: Grant["dispatch"];
  signal: AbortSignal;
};
export type SyntheticReads = ReadonlyMap<
  string,
  { json: string; account?: string }
> & { readonly signed?: SignedRehearsal };
type Plan = Extract<NativePlan, { kind: "serviceRead" }>;

export function serviceReadFrame(
  turn: HeldTurn,
  held: Held,
  plan: Plan,
  fixtures: SyntheticReads,
) {
  const { run } = held;
  const signed = fixtures.signed;
  const signal =
    signed && AbortSignal.any([signed.signal, scopeLossSignal(run)]);
  const frame = nativeReadDiscovery(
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
  let proposed: string | undefined;
  let phase: "open" | "sealed" | "spent" = "open";
  const read: ApiTool = {
    description:
      "Stage one authorized read using a listed ref. No arguments other than ref. Execution is deferred until after the model returns.",
    schema: {
      type: "object",
      properties: { ref: { type: "string" } },
      required: ["ref"],
      additionalProperties: false,
    },
    execute: async (input) => {
      if (phase !== "open") return { staged: false };
      // A second attempt before sealing invalidates the first claim. Once
      // sealed, late SDK callbacks cannot change what the host will resolve.
      proposed = frame.claim(input);
      return { staged: !!proposed };
    },
  };
  async function resolve() {
    const origin = proposed;
    if (
      !origin ||
      names.conflict ||
      names.matches.some((c) => originOf(c) !== origin)
    )
      return;
    const choice = plan.choices.get(origin);
    const at = connectionAt(run, origin);
    const apis = at?.company?.document.apis;
    const api = apis?.[0];
    if (
      !choice ||
      !at?.company ||
      apis?.length !== 1 ||
      api?.type !== "openapi" ||
      !origin.endsWith(".example") ||
      !origin.startsWith("https://") ||
      new URL(api.url).origin !== origin ||
      new URL(api.url).href !== api.url ||
      /[?#]/.test(api.url) ||
      !api.url.startsWith(origin + "/")
    )
      return;
    const { operation, contract } = choice.aside;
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
    if (signed) {
      const servers = (spec as { servers?: unknown }).servers;
      if (
        !Array.isArray(servers) ||
        servers.length !== 1 ||
        servers[0]?.url !== origin
      )
        return;
    }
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
            current() && nativeDefaultResource(at, origin, url);
          if (!eligible()) return;
          const send = nativeReadGrant({
            connection: at,
            target: { apiBase: origin, url, scopes },
            issuance: signed.issuance.get(origin),
            operator: signed.operator,
            signal,
            current: eligible,
            dispatch: async (endpoint, init, beforeSend) => {
              if (!eligible() || !(await frame.checkpoint()) || !eligible())
                return;
              return signed.dispatch(endpoint, init, beforeSend);
            },
          });
          const result = await send(url, method, body, scopes);
          if (!eligible() || Buffer.byteLength(JSON.stringify(result)) > 16000)
            return;
          return result;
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
    const output: unknown = await tool.execute({});
    if (!current()) return;
    const fact = observation(operation, output);
    if (!fact?.measure) return;
    const results = [{ tool: operation, output }];
    const text = grounding(run, turn.asked).render(String(fact.values[0]), [], {
      origin,
      results,
    });
    if (
      !text.includes(
        `${fact.measure.field}: ${fact.values[0]} ${fact.measure.unit}`,
      )
    )
      return;
    return { text, at, results };
  }
  return {
    metadata: { list_services: frame.list, read_service: read },
    close() {
      if (phase === "open") phase = "sealed";
      frame.close();
    },
    async answer() {
      if (phase !== "sealed") return;
      phase = "spent";
      const result = await resolve().catch(() => undefined);
      if (!result || !current()) return;
      const { text, at, results } = result;
      recordOwnTold(run, at, [originOf(at)], turn.asked, text);
      rememberEvidence(run, at, results);
      boundHistory(run);
      return text;
    },
  };
}
