import { Buffer } from "node:buffer";
import { createBudget } from "./direct-budget.mjs";

// No built-in transport, credential lookup or default pricing. A reviewed
// transport must send these exact bytes once, without redirects or retries.
export function directDispatch(
  { directory, model, prices, contextWindow },
  sendOnce,
) {
  if (
    typeof sendOnce !== "function" ||
    !/^gpt-[a-z0-9.-]+-\d{4}-\d{2}-\d{2}$/.test(model) ||
    !(prices?.input > 0 && prices.output > 0)
  )
    throw Error("Missing snapshot, prices or transport");
  const budget = createBudget({ directory, model, prices, contextWindow });
  let halted = false;
  let tail = Promise.resolve();
  // Serialize admission as well as transport. The previous response may
  // still be parsing usage when the host moves to its next model stage.
  function boundary(input, init, meta) {
    const previous = tail;
    const deadline = globalThis.AbortSignal.timeout(30_000);
    const signal = init?.signal
      ? globalThis.AbortSignal.any([init.signal, deadline])
      : deadline;
    const request = { ...init, signal };
    const turn = { ...meta };
    const work = previous.then(() => dispatch(input, request, turn));
    tail = work.then(
      () => undefined,
      () => undefined,
    );
    return work;
  }

  async function dispatch(input, init, meta) {
    if (halted) throw Error("Campaign halted");
    try {
      if (
        String(input) !== "https://api.openai.com/v1/responses" ||
        init?.method !== "POST" ||
        typeof init.body !== "string"
      )
        throw Error("Unexpected destination or payload");
      const wire = init.body;
      const body = JSON.parse(wire);
      if (
        body.model !== model ||
        body.store !== false ||
        !Array.isArray(body.input) ||
        !Number.isSafeInteger(body.max_output_tokens) ||
        body.max_output_tokens < 1 ||
        body.max_output_tokens > 512 ||
        body.stream ||
        body.background ||
        body.previous_response_id ||
        body.conversation ||
        body.prompt ||
        (body.service_tier !== undefined && body.service_tier !== "default") ||
        body.tools?.some((tool) => tool.type !== "function")
      )
        throw Error("Unapproved request");
      init.signal?.throwIfAborted();
      const ticket = budget.reserve(meta, Buffer.byteLength(wire));
      // Never pass metadata, SDK headers, credentials or eval labels to transport.
      const { signal } = init;
      let abort;
      const cancelled = new Promise((_, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
      });
      // Never settle inside the losing branch: even a transport that ignores
      // abort and returns late cannot reopen the campaign.
      const receive = async () => {
        signal.throwIfAborted();
        const response = await sendOnce(wire, signal);
        if (!response.ok || response.redirected)
          throw Error("Unconfirmed provider response");
        return { response, result: await response.clone().json() };
      };
      const { response, result } = await Promise.race([
        receive(),
        cancelled,
      ]).finally(() => signal.removeEventListener("abort", abort));
      signal.throwIfAborted();
      if (
        result.model !== model ||
        result.status !== "completed" ||
        result.error ||
        !Array.isArray(result.output) ||
        result.usage?.output_tokens > body.max_output_tokens
      )
        throw Error("Unconfirmed provider outcome");
      budget.settle(ticket, result.usage);
      return response;
    } catch (error) {
      halted = true;
      budget.unconfirmed();
      throw error;
    }
  }
  return { boundary, summary: budget.summary };
}
