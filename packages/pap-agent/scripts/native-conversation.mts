/** Standalone only. No implicit key loading or retries. */
import { Buffer } from "node:buffer";
import process from "node:process";
import { model, pilot, casesFor } from "../src/native-conversation-fixture";

const variant = process.argv[2] === "--live-scope" ? "scope" : "base";
const plan = {
  variant,
  model,
  effort: "low",
  turns: casesFor(variant).reduce((n, s) => n + s.turns.length, 0),
  maxRequests: variant === "scope" ? 6 : 14,
  maxBytesPerRequest: 16000,
  maxOutputTokens: 512,
};
const log = (value: unknown) =>
  process.stdout.write(JSON.stringify(value) + "\n");
if (process.argv.length === 2) log(plan);
else if (
  process.argv.length === 3 &&
  (process.argv[2] === "--live" || variant === "scope") &&
  process.env.OPENAI_API_KEY
) {
  const send = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async (url, options) => {
    if (
      String(url) !== "https://api.openai.com/v1/responses" ||
      options?.method !== "POST" ||
      typeof options.body !== "string" ||
      Buffer.byteLength(options.body) > plan.maxBytesPerRequest ||
      requests >= plan.maxRequests
    )
      throw Error("Outside pilot bounds");
    const body = JSON.parse(options.body);
    if (
      body.model !== model ||
      body.reasoning?.effort !== plan.effort ||
      body.store !== false ||
      body.stream
    )
      throw Error("Unexpected model configuration");
    requests++;
    const start = performance.now();
    const response = await send(url, {
      ...options,
      body: JSON.stringify({
        ...body,
        max_output_tokens: plan.maxOutputTokens,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) {
      log({ requests, status: response.status });
      throw Error("Provider failed");
    }
    const result = await response.clone().json();
    log({
      requests,
      status: response.status,
      model: result.model,
      usage: result.usage,
      ms: Math.round(performance.now() - start),
    });
    if (
      !result.usage ||
      result.status !== "completed" ||
      !(result.model === model || result.model?.startsWith(model + "-"))
    )
      throw Error("Incomplete or unexpected result");
    return response;
  };
  try {
    await pilot(process.env.OPENAI_API_KEY, log, variant);
  } catch {
    log({ stopped: true, requests });
    process.exitCode = 1;
  } finally {
    globalThis.fetch = send;
  }
} else
  throw Error("Supply --live and OPENAI_API_KEY, or no arguments for the plan");
