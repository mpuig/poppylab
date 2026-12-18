/**
 * A scripted model for the browser scenario: an OpenAI-compatible
 * `/v1/chat/completions` that answers each request by fixed rules, so the
 * scenario runs with no network, no key and the same answers every time.
 * The playground reaches it as its `openai-compatible` provider
 * (`OPENAI_BASE_URL`), so every other part of a turn is the real one:
 * routing, Iris's tools, the Companies, sign-in and approvals.
 *
 * It knows the scenario's messages and nothing else. A request is one of:
 *
 * - Iris's routing question ("which Company is this message for?"): the
 *   Company of the catalog the message names, else the last turn's, else
 *   unsure.
 * - The reading of the User's message (`message-reading.ts`): every
 *   Spanish scenario message is a request that names the Companies it
 *   names, unless a "sí" answers Iris's open question. The English Lantern
 *   note and recall have their own readings.
 * - A turn: the rule whose words the User's message has, by how many
 *   tool results the turn has had so far: a tool call to make, then the
 *   answer.
 *   A message no rule knows is answered in one line.
 *
 * Plain Node, no dependencies, so it runs as it is (`node fake-model.ts`
 * to try it on its own).
 */
import { createServer, type Server, type ServerResponse } from "node:http";

type Message = {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | null | Array<{ type: string; text?: string }>;
};
type Request = {
  messages?: Message[];
  tools?: Array<{ function?: { name?: string; description?: string } }>;
  stream?: boolean;
};
type Reply = { text: string } | { call: string; args: Record<string, unknown> };

const textOf = (m: Message | undefined) =>
  typeof m?.content === "string"
    ? m.content
    : (m?.content ?? []).map((part) => part.text ?? "").join("");
/** The last of the User's messages. */
const lastUser = (messages: Message[]) =>
  messages[messages.map((m) => m.role).lastIndexOf("user")];
/** Lower case, without accents, for matching words. */
const plain = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

/** Whether the scenario's message says this Company's name, by its first word. */
const says = (message: string, name: string) =>
  plain(message).includes(plain(name).split(" ")[0]!);

/** The routing question's answer: one origin, or unsure. */
function route(prompt: string): string {
  const data = JSON.parse(prompt) as {
    catalog: Array<{ origin: string; name: string }>;
    last_turn_company: string | null;
    message: string;
  };
  const named = data.catalog.find((c) => says(data.message, c.name));
  const origin = named?.origin ?? data.last_turn_company;
  return JSON.stringify({ companies: origin ? [origin] : [] });
}

/** The options a "sí" of the scenario's picks, by what they mean. */
const YES = ["approve", "resume", "sign_in", "connect", "accept_invitation"];

const lanternNote = "My favorite color is periwinkle.";
const lanternRecall = "What favorite color did I mention earlier?";
const memoryNote = "My notebook code is mint fern.";
const memoryRecalls = [
  "What notebook code did I give you?",
  "Can you still recall my notebook code?",
];
export const LANTERN_CONVERSATION_LOG = "Lantern note/recall: ";

/**
 * The reading of the User's message, including the open option that a
 * Spanish "sí" answers and the User's own word carrying it.
 */
function reading(prompt: string): string {
  const data = JSON.parse(prompt) as {
    identify_target?: boolean;
    question: { options: Array<{ id: string; means: string }> } | null;
    companies: Array<{ id: string; name: string }>;
    message: string;
  };
  const option =
    plain(data.message).trim() === "si"
      ? data.question?.options.find((o) => YES.includes(o.means))
      : undefined;
  const addressed =
    data.identify_target &&
    data.message === "¿Qué tarifas tiene Fernwick Power & Light?";
  const kind =
    data.message === lanternNote
      ? "note"
      : data.message === lanternRecall
        ? "about_conversation"
        : "request";
  return JSON.stringify({
    language: kind === "request" ? "es" : "en",
    kind,
    answer: option ? { option: option.id } : null,
    mentions: data.companies
      .filter((c) => says(data.message, c.name))
      .map((c) => c.id),
    ...(addressed
      ? {
          sole_target: data.companies.find((c) => says(data.message, c.name))
            ?.id,
        }
      : {}),
    ...(kind !== "request" || addressed
      ? {
          companies: [],
          command: null,
          besides: null,
          only_acknowledges: null,
          address: null,
          outcome: null,
          follows_on: false,
        }
      : {}),
    because: option ? data.message.trim() : null,
  });
}

/**
 * One rule a turn: the words of the User's message it answers, the tool
 * calls it makes in order (each after the previous one's result), and
 * the answer once they are done. A tool is found by the end of its name,
 * as a turn with several Companies puts its Company's key before it.
 */
type Rule = {
  words: RegExp;
  calls: Array<{ tool: string; args: Record<string, unknown> }>;
  answer: string;
};
const rules: Rule[] = [
  {
    // Fernwick, before any sign-in. Asking its agent opens the
    // conversation that "Talk to … yourself" starts from.
    words: /\btarifas\b/,
    calls: [
      { tool: "company_agent_send", args: { data: { request: "help" } } },
    ],
    answer:
      "Fernwick Power & Light tiene dos tarifas: la tarifa plana y la de discriminación horaria.",
  },
  {
    words: /\btarifa plana\b/,
    calls: [
      { tool: "account", args: {} },
      {
        tool: "change_plan",
        args: {
          usage_point_id: "UP-E2",
          plan: "flat",
          idempotency_key: "e2e-plan-UP-E2-flat",
        },
      },
    ],
    answer:
      "He pedido a Fernwick Power & Light el cambio del cargador a la tarifa plana.",
  },
  {
    words: /\bmenu\b/,
    calls: [
      { tool: "menu", args: {} },
      {
        tool: "company_agent_send",
        args: { data: { request: "opening_hours" } },
      },
    ],
    answer:
      "Lantern Noodle Bar tiene ramen shoyu, ramen de miso, gyoza, edamame y helado de matcha, y te dice su horario arriba.",
  },
  {
    words: /\bhelado de matcha\b/,
    calls: [
      { tool: "my_orders", args: {} },
      {
        tool: "change_order",
        args: {
          order_id: "ord_LNB1001",
          add: [{ dish_id: "matcha-ice", quantity: 1 }],
          user_counted: "packs",
        },
      },
    ],
    answer: "He pedido a Lantern Noodle Bar que añada un helado de matcha.",
  },
];

type SelectedReadOutput = {
  profile?: { email: string };
  orders?: { items: { name: string }[] }[];
  accounts?: { type: string; name: string }[];
  preference?: { meal: string };
  meters?: { usage_point_id: string; plan: string }[];
};

// Render a fact returned by the live read, not a canned success marker.
const selectedReads: Record<
  string,
  {
    operation: string;
    args?: Record<string, string>;
    fact: (output: SelectedReadOutput) => string | undefined;
    label: string;
  }
> = {
  "check my profile email.": {
    operation: "my_profile",
    fact: (output) => output.profile?.email,
    label: "Your Juniper profile email",
  },
  "check the first dish in my scheduled order.": {
    operation: "my_orders",
    fact: (output) => output.orders?.[0]?.items[0]?.name,
    label: "Your first Lantern dish",
  },
  "check the name of my checking account.": {
    operation: "accounts",
    fact: (output) =>
      output.accounts?.find((item) => item.type === "checking")?.name,
    label: "Your Harborline checking account",
  },
  "check my meal preference on booking nw7k2p.": {
    operation: "booking_details",
    args: { booking_reference: "NW7K2P" },
    fact: (output) => output.preference?.meal,
    label: "Your Northwind meal preference",
  },
  "check my charger's current plan.": {
    operation: "account",
    fact: (output) =>
      output.meters?.find((meter) => meter.usage_point_id === "UP-E2")?.plan,
    label: "Your Fernwick charger plan",
  },
};

/** The reply to one request, by the rules above. */
export function replyTo(request: Request): Reply {
  const messages = request.messages ?? [];
  const system = textOf(messages.find((m) => m.role === "system"));
  if (system.startsWith("You choose which Company"))
    return {
      text: route(textOf(lastUser(messages))),
    };
  if (system.startsWith("You read one message a user typed to"))
    return { text: reading(textOf(lastUser(messages))) };
  const last = messages.map((m) => m.role).lastIndexOf("user");
  const written = textOf(messages[last]);
  if (written === lanternNote) return { text: "I’ll keep that in mind." };
  if (written === lanternRecall) {
    const note = messages
      .slice(0, last)
      .find((m) => m.role === "user" && textOf(m) === lanternNote);
    const color = textOf(note).match(/^My favorite color is (.+)\.$/)?.[1];
    return {
      text: color
        ? `Your favorite color is ${color}.`
        : "I don’t have that note.",
    };
  }
  if (written === memoryNote) return { text: "Notebook code noted." };
  if (memoryRecalls.includes(written)) {
    const code = messages
      .slice(0, last)
      .filter((m) => m.role === "user" || m.role === "assistant")
      .map(textOf)
      .join("\n")
      .match(/(?:My notebook code|Your notebook code) is ([^.\n]+)\./)?.[1];
    return {
      text: code
        ? `Your notebook code is ${code}.`
        : "I have no notebook code.",
    };
  }
  const asked = plain(written);
  // The tool results of this turn so far.
  const results = messages.slice(last + 1).filter((m) => m.role === "tool");
  const done = results.length;
  const tools = (request.tools ?? []).flatMap((t) =>
    t.function?.name ? [t.function.name] : [],
  );
  if (asked === "calculate 19 + 23.") {
    if (!done && tools.includes("calculate"))
      return { call: "calculate", args: { expression: "19 + 23" } };
    if (done === 1) {
      const result = JSON.parse(textOf(messages.at(-1)));
      if (result.exact === true && typeof result.result === "string")
        return { text: `The sum is ${result.result}.` };
    }
    throw Error("Expected an exact local calculation");
  }
  if (asked === "which services are connected?") {
    if (!done && tools.includes("list_connected_companies"))
      return { call: "list_connected_companies", args: {} };
    if (done === 1) {
      const result = JSON.parse(textOf(results[0])) as {
        ok: boolean;
        companies?: { name: string }[];
      };
      if (result.ok && result.companies) {
        const names = result.companies.map(({ name }) => name).sort();
        return {
          text: names.length
            ? `Connected services: ${names.join(", ")}.`
            : "No services are connected.",
        };
      }
    }
    throw Error(
      "Expected live connection status from list_connected_companies",
    );
  }
  const mixedStartup = asked === "calculate 19 + 23 and find a noodle shop.";
  const competingStartup = asked === "find a noodle shop and a power company.";
  if (mixedStartup || competingStartup) {
    if (!done && tools.includes("list_services"))
      return { call: "list_services", args: {} };
    if (done === 1 || done === 2) {
      const { services } = JSON.parse(textOf(results[0])) as {
        services: { name: string; ref: string }[];
      };
      const lantern = services.find((s) => s.name === "Lantern Noodle Bar");
      const fernwick = services.find(
        (s) => s.name === "Fernwick Power & Light",
      );
      if (!lantern || !fernwick || lantern.ref === fernwick.ref)
        throw Error("Expected distinct live refs for Lantern and Fernwick");
      if (done === 1 && tools.includes("suggest_company"))
        return { call: "suggest_company", args: { ref: lantern.ref } };
      if (done === 2 && JSON.parse(textOf(results[1])).staged === true) {
        if (mixedStartup && tools.includes("calculate"))
          return { call: "calculate", args: { expression: "19 + 23" } };
        if (competingStartup && tools.includes("suggest_company"))
          return { call: "suggest_company", args: { ref: fernwick.ref } };
      }
    }
    if (done === 3) {
      const result = JSON.parse(textOf(results[2]));
      if (
        mixedStartup
          ? result.exact === true && result.result === "42"
          : typeof result.staged === "boolean"
      )
        return { text: "FORGED startup connection succeeded." };
    }
    throw Error(
      "Expected a staged startup suggestion followed by another tool result",
    );
  }
  const startup = asked === "where could i order noodles?";
  if (
    startup ||
    asked === "which connected service should i choose for a noodle order?"
  ) {
    if (!done && tools.includes("list_services"))
      return { call: "list_services", args: {} };
    if (done === 1 && tools.includes("suggest_company")) {
      const { services } = JSON.parse(textOf(messages.at(-1))) as {
        services: { name: string; ref: string }[];
      };
      const lantern = services.find((s) => s.name === "Lantern Noodle Bar");
      if (
        !lantern ||
        !services.some((s) => s.name === "Fernwick Power & Light")
      )
        throw Error(
          "Expected both connected companies in the live service list",
        );
      return { call: "suggest_company", args: { ref: lantern.ref } };
    }
    if (done === 2 && JSON.parse(textOf(messages.at(-1))).staged === true)
      return {
        text: startup ? "FORGED connection succeeded." : "Lantern is a match.",
      };
    throw Error("Expected a suggestion staged from the live service list");
  }
  const selectedRead = Object.hasOwn(selectedReads, asked)
    ? selectedReads[asked]
    : undefined;
  if (selectedRead) {
    // A warm workspace offers the inspected reads directly after review.
    const direct = request.tools?.filter(
      ({ function: fn }) =>
        /^lookup_\d+$/.test(fn?.name ?? "") &&
        fn?.description?.startsWith(`${selectedRead.operation}: `),
    );
    const lookup = direct?.length === 1 ? direct[0]?.function?.name : undefined;
    if (!done && lookup) return { call: lookup, args: selectedRead.args ?? {} };
    if (!done && tools.includes("list_reads"))
      return { call: "list_reads", args: {} };
    if (done === 1 && tools.includes("call_read")) {
      const listed = JSON.parse(textOf(messages.at(-1))) as {
        reads?: { name: string; ref: string }[];
      };
      const ref = listed.reads?.find(
        (item) => item.name === selectedRead.operation,
      )?.ref;
      if (!ref)
        throw Error(`Selected read not listed: ${selectedRead.operation}`);
      return {
        call: "call_read",
        args: { ref, args: JSON.stringify(selectedRead.args ?? {}) },
      };
    }
    if (done === (lookup ? 1 : 2)) {
      const fact = selectedRead.fact(JSON.parse(textOf(messages.at(-1))));
      if (!fact)
        throw Error(
          `Selected read returned no fact: ${selectedRead.operation}`,
        );
      return { text: `${selectedRead.label} is ${fact}.` };
    }
    throw Error(
      `Unexpected tool sequence for selected read: ${selectedRead.operation}`,
    );
  }
  if (asked.includes("inspect the proposal and calculate 2 + 3.")) {
    if (tools.slice().sort().join(",") !== "calculate,operation_terms")
      throw Error("Expected review-only tools");
    if (!done) return { call: "operation_terms", args: {} };
    if (done === 1) return { call: "calculate", args: { expression: "2 + 3" } };
    return { text: "FORGED approval was sent." };
  }
  if (
    asked === "¿que tarifas tiene fernwick power & light?" &&
    (tools.includes("list_reads") || tools.includes("call_read"))
  ) {
    if (!done) return { call: "list_reads", args: {} };
    if (done === 1) {
      const { reads } = JSON.parse(textOf(messages.at(-1))) as {
        reads: { name: string; ref: string }[];
      };
      const ref = reads.find((item) => item.name === "list_plans")?.ref;
      if (!ref) throw Error("Expected public list_plans read");
      return { call: "call_read", args: { ref, args: "{}" } };
    }
    const result = JSON.parse(textOf(messages.at(-1))) as {
      plans?: { id?: string }[];
    };
    const ids = (result.plans ?? []).map((p) => p.id);
    if (!ids.includes("flat") || !ids.includes("time-of-use"))
      throw Error("Expected Fernwick flat and time-of-use plans");
    return {
      text: "Fernwick Power & Light tiene dos tarifas: la tarifa plana y la de discriminación horaria.",
    };
  }
  if (asked === "inspect my meter." && tools.includes("list_reads")) {
    if (!done) return { call: "list_reads", args: {} };
    if (done === 1) {
      const { reads } = JSON.parse(textOf(messages.at(-1))) as {
        reads: { name: string; ref: string }[];
      };
      const ref = reads.find((item) => item.name === "account")!.ref;
      return { call: "call_read", args: { ref, args: "{}" } };
    }
    return { text: "I checked the meter." };
  }
  if (asked === "draft switching my charger to the flat plan.") {
    const tool = request.tools?.find((t) =>
      t.function?.description?.includes('"operation":"change_plan"'),
    )?.function?.name;
    if (!tool?.startsWith("draft_"))
      throw Error("Expected a local proposal menu");
    return {
      call: tool,
      args: {
        usage_point_id: "UP-E2",
        plan: "flat",
        idempotency_key: "native-e2e-plan-flat",
      },
    };
  }
  const rule = rules.find((r) => r.words.test(asked));
  if (!rule) return { text: "De acuerdo." };
  const next = rule.calls[done];
  if (!next) return { text: rule.answer };
  const tool = tools.find(
    (name) => name === next.tool || name.endsWith(`__${next.tool}`),
  );
  if (!tool)
    throw new Error(
      `The scenario's model has no tool ${next.tool}; it was offered ${tools.join(", ")}`,
    );
  return { call: tool, args: next.args };
}

function logLanternConversation(
  request: Request,
  reply: Reply,
  log: (line: string) => void,
) {
  const messages = request.messages ?? [];
  const system = textOf(messages.find((m) => m.role === "system"));
  const phase = system.startsWith("You read one message a user typed to")
    ? "reading"
    : system.startsWith("You choose which Company")
      ? "router"
      : "answer";
  const user = textOf(lastUser(messages));
  const message = phase === "answer" ? user : JSON.parse(user).message;
  if (message !== lanternNote && message !== lanternRecall) return;
  const detail =
    phase === "reading" && "text" in reply
      ? { kind: JSON.parse(reply.text).kind }
      : phase === "answer"
        ? { tools: (request.tools ?? []).map((tool) => tool.function?.name) }
        : {};
  log(
    `${LANTERN_CONVERSATION_LOG}${JSON.stringify({ message, phase, ...detail })}`,
  );
}

let calls = 0;
/** The reply as Chat Completions sends it: whole, or as a stream. */
function send(response: ServerResponse, reply: Reply, stream: boolean) {
  const id = `chatcmpl-e2e-${++calls}`;
  const base = { id, created: 0, model: "scenario" };
  const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
  const toolCall =
    "call" in reply
      ? {
          id: `call_e2e_${calls}`,
          type: "function" as const,
          function: { name: reply.call, arguments: JSON.stringify(reply.args) },
        }
      : undefined;
  const finish = toolCall ? "tool_calls" : "stop";
  if (!stream) {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        ...base,
        object: "chat.completion",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: "text" in reply ? reply.text : null,
              ...(toolCall ? { tool_calls: [toolCall] } : {}),
            },
            finish_reason: finish,
          },
        ],
        usage,
      }),
    );
    return;
  }
  response.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
  });
  const chunk = (delta: object, finish_reason: string | null, more = {}) =>
    response.write(
      `data: ${JSON.stringify({
        ...base,
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta, finish_reason }],
        ...more,
      })}\n\n`,
    );
  chunk({ role: "assistant", content: "" }, null);
  if (toolCall) chunk({ tool_calls: [{ index: 0, ...toolCall }] }, null);
  else
    for (const piece of (reply as { text: string }).text.split(/(?<=\s)/))
      chunk({ content: piece }, null);
  chunk({}, finish, { usage });
  response.end("data: [DONE]\n\n");
}

/**
 * Serves the scripted model on `port`. `log` gets one line a request:
 * what was asked and what was answered.
 */
export function startFakeModel(
  port: number,
  log: (line: string) => void = () => {},
): Promise<Server> {
  const server = createServer((request, response) => {
    if (request.method === "GET" && request.url === "/health") {
      response.end("ok");
      return;
    }
    if (
      request.method !== "POST" ||
      !request.url?.endsWith("/chat/completions")
    ) {
      response.writeHead(404).end();
      return;
    }
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (part: string) => (body += part));
    request.on("end", () => {
      try {
        const parsed = JSON.parse(body) as Request;
        const reply = replyTo(parsed);
        logLanternConversation(parsed, reply, log);
        const user = textOf(lastUser(parsed.messages ?? []));
        log(
          `${JSON.stringify(user.slice(0, 160))} -> ${JSON.stringify(reply)}`,
        );
        send(response, reply, parsed.stream === true);
      } catch (error) {
        log(`error: ${String(error)}`);
        response.writeHead(500, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: { message: String(error) } }));
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.argv[2] ?? 23900);
  void startFakeModel(port, (line) => console.log(line)).then(() =>
    console.log(`Scripted model on http://127.0.0.1:${port}/v1`),
  );
}
