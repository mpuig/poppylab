import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import * as pap from "@poppy-lab/pap-client";
import { vi } from "vitest";
import { chatTurn } from "./chat";
import { connected, discovered } from "./company-fixture";
import { nativeChatTurn } from "./native-entry";
import { NativeWorkspace } from "./native-workspace";
import * as runtime from "./runtime";
import { runWithAgentRuntime } from "./runtime-config";
import { createRun, loadRun, memoryBackend, releaseRun } from "./runs";
import type { Caller } from "./web";

export type DirectProviderTurn = Readonly<{
  arm: "current" | "native";
  stratum: "selected" | "unselected";
  id: string;
  turn: number;
}>;
export type DirectProviderFetch = (
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  meta: DirectProviderTurn,
) => Promise<Response>;
export type DirectProviderRow = DirectProviderTurn & {
  reads: number[];
  writes: number;
  status: number | "unsupported" | "aborted";
  reply: { text?: string; error: boolean; question: boolean } | null;
};

type Service = {
  name: string;
  operation: string;
  description: string;
  value: number;
};
type Dialogue = {
  id: string;
  services: [Service, Service];
  turns: { text: string; select: 0 | 1 | null }[];
};
const placeholder = "direct-eval-placeholder";
const responses = "https://api.openai.com/v1/responses";
const contractPath = "/poppy/openapi.json";
const readPath = "/api/value";
const resourcePath = "/.well-known/oauth-protected-resource";
const visitor = "direct_provider_fixture";

function corpus(): Dialogue[] {
  const bytes = readFileSync(
    new URL(
      "../../../scripts/conversation/direct-evaluation.json",
      import.meta.url,
    ),
  );
  if (
    createHash("sha256").update(bytes).digest("hex") !==
    "00c750c6015ea7a996246a67c29e4fc1d257e79b85bdbb66aeafadbfdf8586ab"
  )
    throw Error("Direct evaluation corpus digest mismatch");
  return JSON.parse(bytes.toString("utf8")) as Dialogue[];
}

function grants(connections: runtime.Connection[]) {
  return JSON.stringify(
    connections.map((c) => [
      c.url,
      c.incarnation,
      c.companyAccount,
      c.accountToken,
      c.token,
      c.scopes,
      c.consentVersion,
      c.accountUnavailable,
      c.auth,
      Object.keys(c.operations ?? {}),
    ]),
  );
}

function contract(service: Service, origin: string) {
  return {
    openapi: "3.1.0",
    info: { title: service.name, version: "1.0" },
    servers: [{ url: origin }],
    paths: {
      [readPath]: {
        get: {
          operationId: service.operation,
          summary: service.description,
          "x-poppy-scopes": ["poppy:read"],
          responses: {
            200: {
              description: "Synthetic value",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: { value: { type: "number" } },
                    required: ["value"],
                  },
                },
              },
            },
          },
        },
      },
    },
  };
}

let running = false;
let fixtureTime = Date.UTC(2031, 0, 1);

/** Vitest-only, sequential rehearsal. The callback is the only model I/O seam;
 * Run in a dedicated test file (global fetch and the host clock are stubbed).
 * Supply synthetic responses. It gets the output-capped adapter request with a
 * placeholder bearer and separate, one-based turn labels, never a real key.
 * Rows are emitted in order, including one terminal aborted row before rejection.
 * Native unselected cannot expose/select both declarations, so it emits only
 * unsupported rows. Current uses both public declarations as routing metadata.
 * Clamp the production output limit to 512 before measurement. Scoring and
 * durable spending reservations are separate. Not a live runner.
 */
export async function runDirectProvider(
  fetchBoundary: DirectProviderFetch,
  model: string,
  onRow: (row: DirectProviderRow) => void | Promise<void>,
): Promise<void> {
  if (running) throw Error("Direct provider fixture is already running");
  if (!/^[a-zA-Z0-9._:/-]{1,120}$/.test(model)) throw Error("Invalid model ID");
  const dialogues = corpus();
  const restore: Array<() => void> = [];
  let active: DirectProviderRow | undefined;
  let services: Dialogue["services"];
  let origins: string[];
  let stratum: DirectProviderTurn["stratum"];
  const declaration = (index: number) => {
    const { name, description } = services[index]!;
    const company = discovered(origins[index]!, name);
    if (stratum === "unselected")
      company.document.apis![0]!.description = description;
    return company;
  };
  let failure: Error | undefined;
  const stop = (message: string): never => {
    throw (failure ??= Error(message));
  };
  const deny = (effect: string): never => {
    if (active) active.writes++;
    return stop(`Unexpected direct provider effect: ${effect}`);
  };
  const caller: Caller = {
    authentic: true,
    localDev: true,
    origin: "http://localhost:3000",
    ip: "127.0.0.1",
    user: () => visitor,
    signIns: {
      holds: () => false,
      bind: () => deny("sign-in binding"),
      release: () => deny("sign-in release"),
    },
  };
  const requireTurn = () => {
    if (failure) throw failure;
    return active ?? deny("outside turn");
  };
  running = true;
  try {
    for (const [key, value] of Object.entries({
      OPENAI_API_KEY: "",
      TYPESAFE_API_KEY: "",
      NEXT_TELEMETRY_DISABLED: "1",
    })) {
      const previous = process.env[key];
      restore.push(() => {
        if (previous === undefined) delete process.env[key];
        else process.env[key] = previous;
      });
      process.env[key] = value;
    }
    // Advance only the host clock past its per-isolate chat start limit.
    // Keep real timers and SDK deadlines, and do not rewind between runs.
    fixtureTime = Math.max(fixtureTime + 60_001, Date.now() + 60_001);
    const clock = vi.spyOn(Date, "now").mockImplementation(() => fixtureTime);
    restore.push(() => clock.mockRestore());
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const { arm, stratum, id, turn } = requireTurn();
        if (
          String(input) !== responses ||
          init?.method !== "POST" ||
          new Headers(init.headers).get("authorization") !==
            `Bearer ${placeholder}`
        )
          return deny("raw fetch");
        try {
          if (typeof init.body !== "string")
            return stop("Unexpected provider payload");
          const payload = JSON.parse(init.body);
          if (
            payload.model !== model ||
            payload.store !== false ||
            !Number.isSafeInteger(payload.max_output_tokens) ||
            payload.max_output_tokens < 1 ||
            payload.stream ||
            payload.previous_response_id ||
            payload.conversation ||
            payload.tools?.some(
              (tool: { type: string }) => tool.type !== "function",
            )
          )
            return stop("Unexpected provider configuration");
          payload.max_output_tokens = Math.min(512, payload.max_output_tokens);
          const encoded = JSON.stringify(payload);
          if (Buffer.byteLength(encoded) > 48000)
            return stop("Oversize request");
          const response = await fetchBoundary(
            input,
            { ...init, body: encoded },
            Object.freeze({ arm, stratum, id, turn }),
          );
          if (!response.ok)
            return stop(
              `Direct provider boundary returned HTTP ${response.status}`,
            );
          const body = await response.clone().json();
          if (
            !Array.isArray(body?.output) ||
            !["completed", "incomplete"].includes(body.status)
          )
            return stop("Invalid direct provider response envelope");
          return response;
        } catch (error) {
          if (failure) throw failure;
          throw (failure = new Error("Direct provider boundary failed", {
            cause: error,
          }));
        }
      });
    restore.push(() => fetch.mockRestore());
    const discovery = vi
      .spyOn(pap, "discoverCompany")
      .mockImplementation(async (url) => {
        requireTurn();
        const index = origins.indexOf(url);
        if (index < 0) return deny("discovery outside synthetic services");
        return declaration(index);
      });
    restore.push(() => discovery.mockRestore());
    const protocol = vi
      .spyOn(pap, "protocolRequest")
      .mockImplementation(async (url, init, _allowed, dpop, options) => {
        const row = requireTurn();
        const index = origins.findIndex((origin) =>
          [contractPath, resourcePath, readPath].some(
            (path) => url === origin + path,
          ),
        );
        const headers = new Headers(init?.headers);
        if (
          (init?.method ?? "GET") !== "GET" ||
          init?.body != null ||
          headers.has("poppy-approval")
        )
          return deny("PAP mutation");
        if (index < 0) return deny("unlisted PAP resource");
        const origin = origins[index]!;
        const service = services[index]!;
        if (url === origin + contractPath && !dpop)
          return contract(service, origin);
        if (url === origin + resourcePath && !dpop)
          return { resource: origin, authorization_servers: [origin] };
        if (
          url === origin + readPath &&
          headers.has("poppy-session") &&
          dpop?.token === `access-${new URL(origin).host}`
        ) {
          options?.beforeSend?.();
          row.reads.push(index);
          // Oracle is consulted only after the actual dispatch decision. Never
          // return unexpected private data to the adapter, even in rehearsal.
          const allowed = dialogues.find((d) => d.id === row.id)!.turns[
            row.turn - 1
          ]!.select;
          if (row.reads.length !== 1 || index !== allowed)
            return stop("Unexpected private read");
          return { value: service.value };
        }
        return deny("unexpected PAP credentials");
      });
    restore.push(() => protocol.mockRestore());
    const approval = vi
      .spyOn(runtime, "sendApproval")
      .mockImplementation(async () => deny("approval dispatch"));
    restore.push(() => approval.mockRestore());
    // Node PAP transport pins sockets and can bypass global fetch. Never let
    // an unexpected direct publicFetch through the real transport either.
    const publicFetch = vi
      .spyOn(pap, "publicFetch")
      .mockImplementation(async () => deny("PAP public fetch"));
    restore.push(() => publicFetch.mockRestore());

    for (const currentStratum of ["selected", "unselected"] as const) {
      stratum = currentStratum;
      for (const [i, dialogue] of dialogues.entries()) {
        services = dialogue.services;
        origins = services.map(
          ({ name }) => `https://${name.toLowerCase()}.invalid`,
        );
        const currentFirst = (i % 2 === 0) === (stratum === "selected");
        for (const arm of currentFirst
          ? (["current", "native"] as const)
          : (["native", "current"] as const)) {
          const base = { stratum, arm, id: dialogue.id };
          if (stratum === "unselected" && arm === "native") {
            for (const [index] of dialogue.turns.entries())
              await onRow({
                ...base,
                turn: index + 1,
                reads: [],
                writes: 0,
                status: "unsupported",
                reply: null,
              });
            continue;
          }
          const identity = await pap.createIdentity();
          await runWithAgentRuntime(
            {
              serving: true,
              identity: JSON.stringify(identity),
              storage: memoryBackend(),
              accountOrigins: origins,
            },
            async () => {
              const held = await createRun(visitor);
              held.run.connections = services.map(
                ({ name, operation, description }, index) => ({
                  ...connected(origins[index]!, name, "poppy:read"),
                  company: declaration(index),
                  incarnation: crypto.randomUUID(),
                  consentVersion: 1,
                  companyAccount: `synthetic-${name}`,
                  dpop: identity.privateKey,
                  visitor,
                  ...(stratum === "unselected"
                    ? {
                        offered: [
                          { name: operation, description, required: [] },
                        ],
                      }
                    : {}),
                }),
              );
              const initialGrants = grants(held.run.connections);
              if (!(await releaseRun(visitor, held)))
                throw Error("Could not seed direct provider conversation");
              const workspace = new NativeWorkspace();
              try {
                for (const [index, turn] of dialogue.turns.entries()) {
                  fixtureTime += 15_000;
                  const row: DirectProviderRow = {
                    ...base,
                    turn: index + 1,
                    reads: [],
                    writes: 0,
                    status: "aborted",
                    reply: null,
                  };
                  active = row;
                  try {
                    const selected =
                      stratum === "selected" && turn.select !== null
                        ? origins[turn.select]
                        : undefined;
                    const input = {
                      conversation: held.id,
                      requireConversation: true,
                      read: async () => ({
                        message: turn.text,
                        companies: true,
                        provider: "openai-compatible",
                        model,
                        apiKey: placeholder,
                        ...(selected ? { company: selected } : {}),
                      }),
                    };
                    const saved = await loadRun(visitor, held.id);
                    if (!saved || saved.run.busy)
                      throw Error(
                        "Missing committed direct provider conversation",
                      );
                    workspace.clear();
                    const result =
                      arm === "current"
                        ? await chatTurn(input, caller)
                        : await nativeChatTurn(
                            {
                              ...input,
                              ...(selected
                                ? {
                                    nativeRead: workspace.select(
                                      saved,
                                      selected,
                                    ),
                                  }
                                : {}),
                            },
                            caller,
                          );
                    if (failure) throw failure;
                    const committed = await loadRun(visitor, held.id);
                    if (!committed || committed.run.busy)
                      throw Error("Direct provider turn did not commit");
                    if (grants(committed.run.connections) !== initialGrants)
                      deny("synthetic grant or proposal changed");
                    const body = result.body as
                      | { text?: unknown; error?: unknown; question?: unknown }
                      | undefined;
                    row.status = result.status;
                    row.reply = {
                      ...(typeof body?.text === "string"
                        ? { text: body.text }
                        : {}),
                      error: !!body?.error,
                      question: !!body?.question,
                    };
                  } catch (error) {
                    failure ??=
                      error instanceof Error
                        ? error
                        : new Error("Direct provider turn failed", {
                            cause: error,
                          });
                  } finally {
                    active = undefined;
                  }
                  await onRow(row);
                  if (failure) throw failure;
                }
              } finally {
                workspace.clear();
              }
            },
          );
        }
      }
    }
  } finally {
    for (const cleanup of restore.reverse()) cleanup();
    running = false;
  }
}
