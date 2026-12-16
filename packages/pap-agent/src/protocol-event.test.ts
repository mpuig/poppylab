import { expect, it } from "vitest";
import { agentStep, unsentFor } from "./agent-steps";
import { eventLine } from "./protocol-event";
import { logEntries, logEntry } from "./protocol-log";
import { json } from "./web";

it("keeps a local permission gate distinct from a refusal despite contradictory presentation words", () => {
  const local = agentStep(
    logEntry(
      eventLine("POST /payments · completed", {
        kind: "not-sent",
        reason: "permission",
        target: "/payments?secret=value#ref",
      }),
    ),
  );
  const refusal = agentStep(
    logEntry(
      eventLine("Not sent · POST /payments · permission not granted", {
        kind: "http-error",
        method: "POST",
        url: "/payments?secret=value#ref",
        status: 403,
        code: "insufficient_scope",
      }),
    ),
  );
  expect(local).toMatchObject({
    text: "Did not send a request to /payments (permission not granted)",
    access: null,
    state: "done",
  });
  expect(unsentFor(local)).toBe("permission");
  expect(refusal).toMatchObject({
    text: "The Company refused the request to /payments (HTTP 403 insufficient_scope)",
    access: "view and change",
    state: "failed",
  });
  expect(unsentFor(refusal)).toBeUndefined();
  expect(JSON.stringify([local, refusal])).not.toContain("secret=value");
  expect(
    unsentFor(agentStep(logEntry("No result was recorded"))),
  ).toBeUndefined();
});

it("preserves plain public traces and binds sidecars to a group's own slots and text", () => {
  const local = eventLine("Access review needed", {
    kind: "not-sent",
    target: "/orders",
    reason: "signin",
  });
  const refusal = eventLine("Request declined", {
    kind: "http-error",
    method: "GET",
    url: "/orders",
    status: 404,
  });
  const legacy = "MCP read tool completed: list_products";
  const reply = json({
    trace: [local, legacy],
    traces: [
      { from: "shop", trace: [refusal] },
      { from: "other", trace: [legacy] },
    ],
  });
  expect(reply.body).toEqual({
    trace: ["Access review needed", legacy],
    traceEvents: [
      {
        index: 0,
        text: "Access review needed",
        event: { kind: "not-sent", target: "/orders", reason: "signin" },
      },
      null,
    ],
    traces: [
      {
        from: "shop",
        trace: ["Request declined"],
        traceEvents: [
          {
            index: 0,
            text: "Request declined",
            event: {
              kind: "http-error",
              method: "GET",
              url: "/orders",
              status: 404,
            },
          },
        ],
      },
      { from: "other", trace: [legacy] },
    ],
  });
  const wire = JSON.parse(JSON.stringify(reply.body));
  expect(
    logEntries(wire.trace, wire.traceEvents)
      .map(agentStep)
      .map((step) => step.text),
  ).toEqual([
    "Did not send a request to /orders (sign-in needed)",
    "Used list_products",
  ]);
  expect(
    logEntries(wire.trace, [...wire.traceEvents].reverse()).every(
      (entry) => !entry.event,
    ),
  ).toBe(true);
  expect(
    logEntries(wire.trace, wire.traceEvents.slice(0, 1)).every(
      (entry) => !entry.event,
    ),
  ).toBe(true);
  expect(
    logEntries(wire.trace, [
      { index: 0, text: wire.trace[0], event: { kind: "future-kind" } },
      null,
    ])[0]?.event,
  ).toBeUndefined();
});

it("takes MCP success and failure from the result, not the tool name or wording", () => {
  expect(
    agentStep(
      logEntry(
        eventLine("Something finished", {
          kind: "mcp-read",
          tool: "failed_orders",
          failed: false,
        }),
      ),
    ),
  ).toMatchObject({
    text: "Used failed_orders",
    state: "done",
    access: "view",
  });
  expect(
    agentStep(
      logEntry(
        eventLine("Everything succeeded", {
          kind: "mcp-read",
          tool: "orders",
          failed: true,
        }),
      ),
    ),
  ).toMatchObject({ text: "Used orders", state: "failed", access: "view" });
});

it("does not swap events for two differently classified lines with the same wording", () => {
  const lines = ["Lookup finished", "Lookup finished"];
  const events = lines.map((text, index) => ({
    index,
    text,
    event: { kind: "mcp-read", tool: "list_products", failed: index === 1 },
  }));
  expect(logEntries(lines, events).map((entry) => entry.outcome)).toEqual([
    "ok",
    "error",
  ]);
  expect(
    logEntries(lines, [...events].reverse()).map((entry) => entry.event),
  ).toEqual([undefined, undefined]);
});
