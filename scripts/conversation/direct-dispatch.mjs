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
  async function boundary(input, init, meta) {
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
        body.service_tier ||
        body.tools?.some((tool) => tool.type !== "function")
      )
        throw Error("Unapproved request");
      init.signal?.throwIfAborted();
      const ticket = budget.reserve(meta, Buffer.byteLength(wire));
      // Never pass metadata, SDK headers, credentials or eval labels to transport.
      const response = await sendOnce(wire, init.signal);
      if (!response.ok || response.redirected)
        throw Error("Unconfirmed provider response");
      const result = await response.clone().json();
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
      throw error;
    }
  }
  return { boundary, summary: budget.summary };
}
