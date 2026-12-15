/** Offline instrumentation only. No production transport or model credentials. */
import type { runModel } from "@poppy-lab/llm-adapters/server";
import { cedar, type Stage } from "./native-seven-fixture";

export const variants = [
  "current",
  "jev",
  "defer",
  "native",
  "extended",
] as const;
export type Variant = (typeof variants)[number];
export type Scenario = "banks" | "proposal";
type Request = {
  stage: Stage | "jev";
  bytes: number;
  offered: string[];
  requested: string[];
};
export function architectureProbe(scenario: Scenario, variant: Variant) {
  const requests = new Map<number, Request[]>();
  let invoked: string[] = [];
  const wrap =
    (model: typeof runModel): typeof runModel =>
    (provider, messages, tools, config) =>
      model(
        provider,
        messages,
        Object.fromEntries(
          Object.entries(tools).map(([name, tool]) => [
            name,
            {
              ...tool,
              execute: (input?: Record<string, unknown>) => {
                invoked.push(name);
                return tool.execute(input);
              },
            },
          ]),
        ),
        config,
      );
  const errors: string[] = [];
  const jev = variant === "jev" || variant === "defer";
  const add = (
    index: number,
    stage: Request["stage"],
    init: RequestInit,
    offered: string[] = [],
  ) => {
    const wire = String(init.body);
    if (
      init.method !== "POST" ||
      /unused-fixture|access-|refresh-|privateKey|visitor_native_read_fixture|offline-architecture/.test(
        wire,
      )
    )
      errors.push("unsafe envelope");
    const request: Request = {
      stage,
      bytes: Buffer.byteLength(wire),
      offered,
      requested: [],
    };
    const list = requests.get(index) ?? [];
    list.push(request);
    requests.set(index, list);
    return request;
  };
  return {
    wrap,
    takeInvocations() {
      const list = invoked;
      invoked = [];
      return list;
    },
    jev,
    extended: variant === "extended",
    intercept(index: number, url: string, init: RequestInit) {
      if (String(url) === "https://api.openai.com/v1/responses") return;
      if (!jev || String(url) !== "https://api.typesafe.ai/v1/systemone") {
        errors.push("unexpected transport");
        throw Error("Offline only");
      }
      add(index, "jev", init);
      const { questions } = JSON.parse(String(init.body));
      // Fixed routing double. Defer exercises the same integration with a low score.
      const choice =
        scenario === "banks"
          ? index === 1
            ? "unsure"
            : index === 3 || index === 4
              ? cedar
              : "none"
          : index === 1 || index === 6
            ? "none"
            : cedar;
      const answers = Object.fromEntries(
        Object.keys(questions).map((k) => [
          k,
          k === "target"
            ? {
                type: "choice",
                choice,
                confidence: variant === "defer" ? 0.01 : 0.98,
                probabilities: {},
              }
            : { type: "noul", noul: 0.01 },
        ]),
      );
      return Response.json({ model: "offline-architecture", answers });
    },
    async capture(
      info: { index: number; stage: Stage; names: string[] },
      init: RequestInit,
      response: Response,
    ) {
      const request = add(info.index, info.stage, init, info.names);
      const body = JSON.parse(String(init.body));
      if (body.model !== "gpt-6-luna" || body.store !== false)
        errors.push("unexpected model");
      const { output } = await response.clone().json();
      for (const item of output)
        if (item.type === "function_call") {
          if (!info.names.includes(item.name))
            errors.push(
              `unavailable ${item.name} on ${scenario}/${variant}/${info.index}`,
            );
          request.requested.push(item.name);
        }
      return response;
    },
    finish() {
      if (errors.length) throw Error(errors.join("; "));
      return requests;
    },
  };
}
export type ArchitectureProbe = ReturnType<typeof architectureProbe>;
