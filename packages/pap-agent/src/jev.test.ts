import { afterEach, describe, expect, it, vi } from "vitest";
import {
  jevAvailable,
  jevRouteCompany,
  jevSemanticClassifier,
  jevSystemOne,
} from "./jev";
import type { SemanticClassifier } from "./semantic-classifier";
import { runWithAgentRuntime } from "./runtime-config";
import type { ConversationObservation } from "./conversation-metrics";

afterEach(() => {
  vi.unstubAllEnvs();
});

const scores = {
  correction: { type: "noul", noul: 0.03 },
  topic_change: { type: "noul", noul: 0.03 },
  continuation: { type: "noul", noul: 0.03 },
  interruption: { type: "noul", noul: 0.03 },
};

describe("Jev System One client", () => {
  it("stays disabled when TYPESAFE_API_KEY is not set", async () => {
    vi.stubEnv("TYPESAFE_API_KEY", "");
    expect(jevAvailable()).toBe(false);
    const res = await jevSystemOne({
      state: "hello",
      questions: { q: { type: "noul", instructions: "greeting" } },
    });
    expect(res).toBeUndefined();
  });

  it("routes confidently to a company based on calibrated confidence", async () => {
    vi.stubEnv("TYPESAFE_API_KEY", "ts_test_key");
    const fetchMock = vi.fn(async () =>
      Response.json({
        model: "jev-1.14.0",
        answers: {
          ...scores,
          target: {
            type: "choice",
            choice: "http://northwind.localhost:4400",
            confidence: 0.94,
            probabilities: {
              "http://northwind.localhost:4400": 0.96,
              "http://juniper.localhost:4100": 0.02,
              none: 0.01,
              unsure: 0.01,
            },
          },
          needs_multiple: { type: "noul", noul: 0.03 },
        },
      }),
    );

    const routed = await jevRouteCompany(
      {
        message: "Búscame uno de Port Aurora a Sunmere para el 3 de junio",
        companies: [
          {
            origin: "http://northwind.localhost:4400",
            name: "Northwind Air",
            kind: "airline",
            connected: true,
          },
          {
            origin: "http://juniper.localhost:4100",
            name: "Juniper Market",
            kind: "grocery",
            connected: true,
          },
        ],
        connectedCount: 2,
        named: [],
        lastTaskWasMultiple: false,
      },
      jevSemanticClassifier(fetchMock),
    );

    expect(routed).toEqual({ chosen: "http://northwind.localhost:4400" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to LLM (undefined) when needs_multiple probability is high", async () => {
    vi.stubEnv("TYPESAFE_API_KEY", "ts_test_key");
    const fetchMock = vi.fn(async () =>
      Response.json({
        model: "jev-1.14.0",
        answers: {
          ...scores,
          target: {
            type: "choice",
            choice: "http://harbor.localhost:4300",
            confidence: 0.7,
            probabilities: {},
          },
          needs_multiple: { type: "noul", noul: 0.91 },
        },
      }),
    );

    const routed = await jevRouteCompany(
      {
        message: "Pay my Fernwick bill from Harborline checking",
        companies: [
          {
            origin: "http://harbor.localhost:4300",
            name: "Harborline Bank",
            connected: true,
          },
          {
            origin: "http://fernwick.localhost:4500",
            name: "Fernwick Power & Light",
            connected: true,
          },
        ],
        connectedCount: 2,
        named: [],
        lastTaskWasMultiple: false,
      },
      jevSemanticClassifier(fetchMock),
    );

    expect(routed).toBeUndefined();
  });
});

const routeInput = {
  message: "When does my electricity bill come due?",
  companies: [
    { origin: "https://fernwick.invalid", name: "Fernwick", connected: true },
    {
      origin: "https://harborline.invalid",
      name: "Harborline",
      connected: true,
    },
  ],
  connectedCount: 2,
  named: [],
  lastTaskWasMultiple: false,
};

const neutralAnswers = {
  target: {
    type: "choice",
    choice: "https://fernwick.invalid",
    confidence: 0.9,
  },
  correction: { type: "score", score: 0 },
  topic_change: { type: "score", score: 0 },
  continuation: { type: "score", score: 0 },
  interruption: { type: "score", score: 0 },
  needs_multiple: { type: "score", score: 0 },
} as const;

describe("jevRouteCompany with an injected SemanticClassifier", () => {
  it("distinguishes decisions, abstentions and timeouts without logging the choice or scoring a disabled route", async () => {
    vi.stubEnv("TYPESAFE_API_KEY", "");
    const events: ConversationObservation[] = [];
    await runWithAgentRuntime({ observe: (s) => events.push(s) }, async () => {
      await jevRouteCompany(routeInput);
      await jevRouteCompany(routeInput, {
        classify: async () => neutralAnswers,
      });
      await jevRouteCompany(routeInput, {
        classify: async () => ({
          ...neutralAnswers,
          target: { ...neutralAnswers.target, choice: "none" },
        }),
      });
      await jevRouteCompany(routeInput, { classify: async () => ({}) });
      await jevRouteCompany(routeInput, { classify: async () => undefined });
      await jevRouteCompany(
        { ...routeInput, timeoutMs: 5 },
        { classify: () => new Promise(() => {}) },
      );
    });
    expect(events.map((s) => s.metric)).toEqual([
      "system_one.company",
      "system_one.none",
      "system_one.defer",
      "system_one.unavailable",
      "system_one.timeout",
    ]);
    expect(events.every((s) => typeof s.ms === "number")).toBe(true);
    expect(JSON.stringify(events)).not.toMatch(/fernwick|electricity/i);
  });

  it("uses provider-neutral questions and answers without a TypeSafe key", async () => {
    vi.stubEnv("TYPESAFE_API_KEY", "");
    const classify = vi.fn<SemanticClassifier["classify"]>(
      async () => neutralAnswers,
    );
    expect(await jevRouteCompany(routeInput, { classify })).toEqual({
      chosen: "https://fernwick.invalid",
    });
    expect(classify).toHaveBeenCalledOnce();
    expect(classify.mock.calls[0]?.[0]).toMatchObject({
      questions: { target: { type: "choice" }, correction: { type: "score" } },
      state: { message: routeInput.message, companies: routeInput.companies },
    });
  });

  it("defers to ordinary routing when the injected provider rejects or omits a required score", async () => {
    await expect(
      jevRouteCompany(routeInput, {
        classify: async () => {
          throw new Error("provider unavailable");
        },
      }),
    ).resolves.toBeUndefined();
    await expect(
      jevRouteCompany(routeInput, {
        classify: async () => ({ ...neutralAnswers, interruption: undefined }),
      }),
    ).resolves.toBeUndefined();
  });

  it("aborts on deadline and defers even if the injected provider ignores cancellation", async () => {
    const classify = vi.fn<SemanticClassifier["classify"]>(
      () => new Promise(() => {}),
    );
    await expect(
      jevRouteCompany({ ...routeInput, timeoutMs: 5 }, { classify }),
    ).resolves.toBeUndefined();
    expect(classify.mock.calls[0]?.[0].signal.aborted).toBe(true);
  });
});
