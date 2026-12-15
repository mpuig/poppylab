import * as model from "@poppy-lab/llm-adapters/server";
import { activeAgentRuntime } from "./runtime-snapshot";
import { observe } from "./observe";

/** Logical calls include tool execution and any recovery, not just inference. */
async function measured<T>(
  kind: "answer" | "question" | "summary",
  call: () => Promise<T>,
) {
  const start = performance.now();
  try {
    const result = await call();
    observe(`system_two.${kind}`, start);
    return result;
  } catch (error) {
    observe(`system_two.${kind}_error`, start);
    throw error;
  }
}

export const askModel: typeof model.askModel = (...args) =>
  measured("question", () => model.askModel(...args));
export const summarize: typeof model.summarize = (...args) =>
  measured("summary", () => model.summarize(...args));
export const runModel: typeof model.runModel = (
  provider,
  messages,
  tools,
  config,
) =>
  measured("answer", () =>
    model.runModel(
      provider,
      messages,
      tools,
      activeAgentRuntime()?.observe ? { ...config, onMetric: observe } : config,
    ),
  );
