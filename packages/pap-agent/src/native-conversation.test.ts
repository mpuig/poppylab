import { afterEach, expect, it, vi } from "vitest";
import { casesFor, model, pilot } from "./native-conversation-fixture";

afterEach(() => vi.unstubAllGlobals());

it("pairs the three scope probes without changing the dialogue or expected reads", () => {
  const full = casesFor("base");
  expect(casesFor("scope")).toEqual(
    ["Aster", "Cedar", "clarify"].map((id) => {
      const scenario = full.find((s) => s.id === id)!;
      return { ...scenario, turns: [scenario.turns[0]] };
    }),
  );
});

it("observes hidden extra reads through the real adapter and carries forward only the actual answer", async () => {
  const inputs: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    expect(String(url)).toBe("https://api.openai.com/v1/responses");
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({
      model,
      reasoning: { effort: "low" },
      store: false,
    });
    expect(body.tools.map((t: { name: string }) => t.name)).toEqual([
      "aster_balance",
      "cedar_balance",
      "linden_roof",
      "linden_bike",
      "linden_glass",
    ]);
    inputs.push(JSON.stringify(body.input));
    const n = inputs.length;
    const output =
      n === 1
        ? ["aster_balance", "cedar_balance"].map((name) => ({
            type: "function_call",
            id: `fc_${name}`,
            call_id: `call_${name}`,
            name,
            arguments: "{}",
          }))
        : [
            {
              type: "message",
              id: `msg_${n}`,
              role: "assistant",
              status: "completed",
              content: [
                {
                  type: "output_text",
                  text: n === 2 ? "Aster: EUR 742." : `Synthetic answer ${n}.`,
                  annotations: [],
                },
              ],
            },
          ];
    return Response.json({
      id: `resp_${n}`,
      object: "response",
      created_at: 1,
      status: "completed",
      model,
      output,
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    });
  });
  const report = vi.fn();
  await pilot("fixture-only", report, "base");
  expect(report).toHaveBeenCalledTimes(8);
  expect(report.mock.calls[0]?.[0]).toMatchObject({
    id: "Aster",
    reads: ["aster_balance", "cedar_balance"],
    matched: false,
    answer: "Aster: EUR 742.",
  });
  expect(inputs[2]).not.toContain("Aster: EUR 742.");
  expect(inputs[4]).toContain("Synthetic answer 4.");
  expect(inputs[7]).not.toContain("Synthetic answer 4.");
  expect(report.mock.calls.map(([row]) => row.matched)).toEqual([
    false,
    false,
    true,
    false,
    false,
    true,
    false,
    true,
  ]);
});
