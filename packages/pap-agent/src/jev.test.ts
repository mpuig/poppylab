import { afterEach, describe, expect, it, vi } from "vitest";
import { jevAvailable, jevRouteCompany, jevSystemOne } from "./jev";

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
      fetchMock as unknown as typeof fetch,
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
      fetchMock as unknown as typeof fetch,
    );

    expect(routed).toBeUndefined();
  });
});
