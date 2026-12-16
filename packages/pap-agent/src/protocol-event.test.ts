import { expect, it } from "vitest";
import { agentStep, unsentFor } from "./agent-steps";
import { pushTraceEvent, type ProtocolEvent } from "./protocol-event";
import { logEntries, logEntry } from "./protocol-log";
import { json } from "./web";

function withEvent(text: string, event: ProtocolEvent) {
  const lines: string[] = [];
  pushTraceEvent(lines, text, event);
  return lines;
}
const typedEntry = (lines: string[]) => logEntries(lines)[0]!;

it("keeps a local permission gate distinct from a refusal despite contradictory presentation words", () => {
  const local = agentStep(
    typedEntry(
      withEvent("POST /payments · completed", {
        kind: "not-sent",
        reason: "permission",
        target: "/payments?secret=value#ref",
      }),
    ),
  );
  const refusal = agentStep(
    typedEntry(
      withEvent("Not sent · POST /payments · permission not granted", {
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
  const local = withEvent("Access review needed", {
    kind: "not-sent",
    target: "/orders",
    reason: "signin",
  });
  const refusal = withEvent("Request declined", {
    kind: "http-error",
    method: "GET",
    url: "/orders",
    status: 404,
  });
  const legacy = "MCP read tool completed: list_products";
  local.push(legacy);
  const reply = json({
    trace: local,
    traces: [
      { from: "shop", trace: refusal },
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

it("redacts request details before exposing plain text and typed facts", () => {
  const url = "/fdx/v6/accounts/a/transactions";
  const lines = withEvent(
    `GET ${url}?offset=2&token=signed-value&limit=50 · FDX-shaped · fdx:TRANSACTIONS`,
    { kind: "request", method: "GET", url: `${url}?token=signed-value#secret` },
  );
  const text = `GET ${url}?offset=2&limit=50 · FDX-shaped · fdx:TRANSACTIONS`;
  expect(lines).toEqual([text]);
  expect(json({ trace: lines }).body).toEqual({
    trace: [text],
    traceEvents: [
      { index: 0, text, event: { kind: "request", method: "GET", url } },
    ],
  });
  expect(typedEntry(lines).text).toBe(
    `GET ${url} · FDX-shaped · fdx:TRANSACTIONS`,
  );
});

it("decodes older framed traces without publishing their framing or Unicode path query", () => {
  const event = { kind: "request", method: "GET", url: "/café" };
  const text = "GET /café · Poppy Session";
  const legacy = `\u001ePoppy trace 1 ${JSON.stringify({
    text: "GET /café?marker=fictional · Poppy Session",
    event: { ...event, url: "/café?marker=fictional" },
  })}`;
  expect(logEntry(legacy)).toMatchObject({ text, event });
  expect(json({ trace: [legacy] }).body).toEqual({
    trace: [text],
    traceEvents: [{ index: 0, text, event }],
  });
});

it("takes MCP success and failure from the result, not the tool name or wording", () => {
  expect(
    agentStep(
      typedEntry(
        withEvent("Something finished", {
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
      typedEntry(
        withEvent("Everything succeeded", {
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
