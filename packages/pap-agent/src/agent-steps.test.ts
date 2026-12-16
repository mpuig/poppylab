import { expect, it } from "vitest";
import { agentStep } from "./agent-steps";
import { logEntry } from "./protocol-log";

const step = (line: string) => agentStep(logEntry(line, 0));

it("describes a read and a change in plain words with their access", () => {
  expect(step("GET /api/orders?token=x · Poppy Session")).toEqual({
    text: "Sent a read request to /api/orders",
    how: "API",
    access: "view",
    state: "done",
  });
  expect(step("POST /api/basket · Poppy Session")).toMatchObject({
    text: "Sent a request to /api/basket",
    access: "view and change",
  });
});

it("never says Iris read or sent a request it stopped before asking", () => {
  expect(step("Not sent · GET /api/account/orders · sign-in needed")).toEqual({
    text: "Did not send a request to /api/account/orders (sign-in needed)",
    how: "API",
    access: null,
    state: "done",
  });
  expect(
    step(
      "Not sent · POST /api/account/delivery-change · permission not granted",
    ).text,
  ).toBe(
    "Did not send a request to /api/account/delivery-change (permission not granted)",
  );
});

it("says the Company refused a request, with its status and code", () => {
  expect(
    step(
      "POST /api/account/payments · refused by the Company · HTTP 409 insufficient_funds",
    ),
  ).toEqual({
    text: "The Company refused the request to /api/account/payments (HTTP 409 insufficient_funds)",
    how: "API",
    access: "view and change",
    state: "failed",
  });
  expect(
    step("GET /api/orders · refused by the Company · HTTP 404"),
  ).toMatchObject({
    text: "The Company refused the request to /api/orders (HTTP 404)",
    access: "view",
    state: "failed",
  });
  // An HTTP 5xx is a failure even if the error code mentions approval.
  expect(
    step("GET /api/orders · request failed · HTTP 503 approval_required"),
  ).toMatchObject({
    text: "Request to /api/orders failed (HTTP 503 approval_required)",
    state: "failed",
  });
});

it("says an approval is waiting and nothing was done", () => {
  expect(step("Approval required · nothing performed")).toMatchObject({
    state: "waiting",
    access: "view and change",
  });
});

it("names Company conversations and setup, and keeps unknown events as written", () => {
  expect(step("Conversation started").how).toBe("Company's agent");
  expect(
    step("Loaded 19 API tools; confirmation is never a model tool").text,
  ).toBe("Found 19 API tools at the Company");
  expect(step("Something new happened").text).toBe("Something new happened");
});

it("names the address a request went to, without its query", () => {
  expect(step("GET /poppy/tasks?cursor=abc · Poppy Session").text).toBe(
    "Sent a read request to /poppy/tasks",
  );
});
