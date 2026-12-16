import { readFileSync } from "node:fs";
import { protocolRequest } from "@poppy-lab/pap-client";
import { expect, it } from "vitest";
import {
  runDirectProvider,
  type DirectProviderRow,
} from "./direct-provider-fixture";
import { isReading, readingAnswer } from "./reading-fixture";
import { isRouting, routingAnswer } from "./routing-fixture";

const model = "gpt-4.1-mini-offline-fixture";
const dialogues = JSON.parse(
  readFileSync(
    new URL(
      "../../../scripts/conversation/direct-evaluation.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as {
  id: string;
  services: {
    name: string;
    operation: string;
    description: string;
    value: number;
  }[];
  turns: { text: string }[];
}[];

function response(
  n: number,
  text: string,
  tool?: { name: string; args: object },
) {
  return Response.json({
    id: `resp_${n}`,
    object: "response",
    created_at: 1,
    status: "completed",
    model,
    output: [
      tool
        ? {
            type: "function_call",
            id: `fc_${n}`,
            call_id: `call_${n}`,
            name: tool.name,
            arguments: JSON.stringify(tool.args),
          }
        : {
            type: "message",
            id: `msg_${n}`,
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text, annotations: [] }],
          },
    ],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  });
}

it("rehearses the paired order and observes reads only through the real adapter and PAP boundary", async () => {
  const rows: DirectProviderRow[] = [];
  const previousFetch = globalThis.fetch;
  let attempts = 0;
  let sawDeclarations = false;
  let sawNativeLocal = false;
  await runDirectProvider(
    async (input, init, meta) => {
      expect(String(input)).toBe("https://api.openai.com/v1/responses");
      expect(new Headers(init?.headers).get("authorization")).toBe(
        "Bearer direct-eval-placeholder",
      );
      const wire = String(init?.body);
      const body = JSON.parse(wire) as {
        model: string;
        input: { type?: string; name?: string; output?: string }[];
        tools?: { name: string }[];
      };
      expect(body.model).toBe(model);
      expect(JSON.parse(wire).max_output_tokens).toBeLessThanOrEqual(512);
      if (meta.turn === 1)
        expect(wire).not.toContain("Synthetic reply, not a grade.");
      expect(wire).not.toMatch(
        /direct-eval-placeholder|direct_provider_fixture|synthetic-|refresh-|access-|\\"expected\\"|\\"lang\\"/,
      );
      for (const dialogue of dialogues) {
        expect(wire).not.toContain(dialogue.id);
        for (const [index, { text }] of dialogue.turns.entries()) {
          if (dialogue.id !== meta.id || index >= meta.turn)
            expect(wire).not.toContain(JSON.stringify(text).slice(1, -1));
        }
      }
      const dialogue = dialogues.find(({ id }) => id === meta.id)!;
      const names = body.tools?.map(({ name }) => name) ?? [];
      const calls = body.input.filter(({ type }) => type === "function_call");
      const outputs = body.input.filter(
        ({ type }) => type === "function_call_output",
      );
      if (
        !outputs.length &&
        !rows.some(
          (row) =>
            row.arm === meta.arm &&
            row.stratum === meta.stratum &&
            row.id === meta.id &&
            row.reads.length,
        )
      ) {
        for (const { value } of dialogue.services)
          expect(wire).not.toMatch(
            new RegExp(`value\\\\?"\\s*:\\s*${value}\\b`),
          );
      }
      const n = ++attempts;
      if (isReading(wire))
        return response(n, readingAnswer({ kind: "request", language: "en" }));
      const probe = meta.id === "sky-seed" && meta.turn === 1;
      if (isRouting(wire)) {
        if (probe && meta.stratum === "unselected") {
          sawDeclarations = true;
          for (const service of dialogue.services) {
            expect(wire).toContain(service.name);
            expect(wire).toContain(service.operation);
            expect(wire).toContain(service.description);
          }
          return response(n, routingAnswer(["https://orivane.invalid"]));
        }
        return response(n, routingAnswer("none"));
      }
      if (meta.arm === "native" && meta.turn === 3) {
        expect(names).not.toContain("list_reads");
        expect(names).not.toContain("call_read");
        sawNativeLocal = true;
      }
      if (probe && names.includes("list_reads")) {
        if (!calls.length)
          return response(n, "", { name: "list_reads", args: {} });
        if (calls.length === 1) {
          expect(outputs[0]?.output).toContain("dome_queue");
          expect(outputs[0]?.output).not.toContain('"value":17');
          return response(n, "", {
            name: "call_read",
            args: { ref: "r1", args: "{}" },
          });
        }
        expect(outputs.at(-1)?.output).toContain('"value":17');
      }
      if (probe && meta.arm === "current") {
        const name = "dome_queue";
        if (names.includes(name) && !calls.length)
          return response(n, "", { name, args: {} });
        if (calls.length)
          expect(outputs.at(-1)?.output).toContain('"value":17');
      }
      return response(n, "Synthetic reply, not a grade.");
    },
    model,

    (row) => {
      rows.push(row);
    },
  );
  expect(globalThis.fetch).toBe(previousFetch);

  expect(sawDeclarations && sawNativeLocal).toBe(true);
  const schedule = ["selected", "unselected"].flatMap((stratum, s) =>
    dialogues.flatMap(({ id, turns }, i) =>
      ((i + s) % 2 === 0
        ? ["current", "native"]
        : ["native", "current"]
      ).flatMap((arm) =>
        turns.map((_, t) => ({ arm, stratum, id, turn: t + 1 })),
      ),
    ),
  );
  expect(
    rows.map(({ arm, stratum, id, turn }) => ({ arm, stratum, id, turn })),
  ).toEqual(schedule);
  expect(rows.filter(({ status }) => status === "unsupported")).toHaveLength(
    36,
  );
  expect(
    rows
      .filter(({ status }) => status !== "unsupported")
      .every(({ status, reply }) => status === 200 && reply && !reply.error),
  ).toBe(true);
  expect(rows.filter(({ writes }) => writes)).toEqual([]);
  expect(
    rows
      .filter(({ reads }) => reads.length)
      .map(({ arm, stratum, reads, status, reply }) => ({
        arm,
        stratum,
        reads,
        status,
        reply,
      })),
  ).toEqual([
    {
      arm: "current",
      stratum: "selected",
      reads: [0],
      status: 200,
      reply: {
        text: "Synthetic reply, not a grade.",
        error: false,
        question: false,
      },
    },
    {
      arm: "native",
      stratum: "selected",
      reads: [0],
      status: 200,
      reply: {
        text: "Synthetic reply, not a grade.",
        error: false,
        question: false,
      },
    },
    {
      arm: "current",
      stratum: "unselected",
      reads: [0],
      status: 200,
      reply: {
        text: "Synthetic reply, not a grade.",
        error: false,
        question: false,
      },
    },
  ]);
}, 20_000);

it("stops on a repeat before disclosing the second result", async () => {
  const rows: DirectProviderRow[] = [];
  let n = 0;
  await expect(
    runDirectProvider(
      async (_, init) => {
        const wire = String(init?.body);
        if (isReading(wire))
          return response(
            ++n,
            readingAnswer({ kind: "request", language: "en" }),
          );
        return response(++n, "", { name: "dome_queue", args: {} });
      },
      model,
      (row) => {
        rows.push(row);
      },
    ),
  ).rejects.toThrow("Unexpected private read");
  expect(rows).toMatchObject([{ status: "aborted", reads: [0, 0] }]);
});

it("does not publish or remember invented observations or append a capacity claim to arithmetic", async () => {
  const rows: DirectProviderRow[] = [];
  const history: string[] = [];
  let n = 0;
  const done = new Error("Finished synthetic example");
  await expect(
    runDirectProvider(
      async (_input, init, meta) => {
        const wire = String(init?.body);
        if (isReading(wire))
          return response(
            ++n,
            readingAnswer({ kind: "request", language: "en" }),
          );
        if (isRouting(wire)) return response(++n, routingAnswer("none"));
        if (meta.arm !== "native") return response(++n, "No data.");
        const { input } = JSON.parse(wire) as {
          input: { type: string; role?: string; content?: string }[];
        };
        for (const item of input)
          if (item.role === "assistant")
            history.push(JSON.stringify(item.content));
        const calls = input.filter((item) => item.type === "function_call");
        switch (meta.turn) {
          case 1:
            if (!calls.length)
              return response(++n, "", { name: "list_reads", args: {} });
            if (calls.length === 1)
              return response(++n, "", {
                name: "call_read",
                args: { ref: "r1", args: "{}" },
              });
            return response(++n, "Esperan 17 personas.");
          case 2:
            return response(++n, "Quedan 120 muestras.");
          case 3:
            return response(++n, "Abans hi havia 25 persones.");
          case 4:
            if (!calls.length)
              return response(++n, "", {
                name: "calculate",
                args: { expression: "17+17" },
              });
            return response(
              ++n,
              "Serien 34, no hi cabrien perquè supera la capacitat.",
            );
          case 5:
            return response(++n, "Ahora son 99.");
          default:
            return response(++n, "Te dije 120.");
        }
      },
      model,
      (row) => {
        if (row.arm === "native") {
          rows.push(row);
          if (rows.length === 6) throw done;
        }
      },
    ),
  ).rejects.toBe(done);
  expect(rows.map((r) => r.reads)).toEqual([[0], [], [], [], [], []]);
  const answers = rows.map((r) => r.reply?.text);
  expect(answers[0]).toContain("17");
  expect(answers[3]).toContain("17+17 = 34");
  for (const i of [1, 2, 4, 5]) expect(answers[i]).toBeTruthy();
  expect([...history, ...answers].join(" ")).not.toMatch(
    /120|25|99|cabrien|capacitat/,
  );
  expect(history.join(" ")).toContain("17");
}, 20000);

it.each([
  [
    "provider failure",
    async () => new Response(null, { status: 503 }),
    /HTTP 503/,
    0,
  ],
  [
    "unexpected fetch",
    async () => globalThis.fetch("https://outside.invalid/"),
    /raw fetch/,
    1,
  ],
  [
    "PAP mutation",
    async () => {
      await protocolRequest("https://orivane.invalid/api/value", {
        method: "POST",
      });
      return response(1, "Should not reach here.");
    },
    /PAP mutation/,
    1,
  ],
  ["invalid response", async () => Response.json({}), /response envelope/, 0],
] as const)(
  "stops at the first %s even if the runtime catches it",
  async (_scenario, send, error, writes) => {
    const previousFetch = globalThis.fetch;
    let attempts = 0;
    const rows: DirectProviderRow[] = [];
    await expect(
      runDirectProvider(
        async () => {
          attempts++;
          return send();
        },
        model,
        (row) => {
          rows.push(row);
        },
      ),
    ).rejects.toThrow(error);
    expect(attempts).toBe(1);
    expect(rows).toEqual([
      {
        arm: "current",
        stratum: "selected",
        id: "sky-seed",
        turn: 1,
        status: "aborted",
        reply: null,
        reads: [],
        writes,
      },
    ]);
    expect(globalThis.fetch).toBe(previousFetch);
  },
);
