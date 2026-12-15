import { describe, expect, it, vi } from "vitest";
import { strictRead } from "./system-zero-fixture";
import { namedFully, pointsAt } from "./company-names";
import { connected } from "./company-fixture";
import { admission, rendezvous, safeReading } from "./fusion-fixture";
import { companies } from "./intelligence-fixture";
import type { ReadingSent } from "./reading-fixture";
import type { Run } from "./runtime";

function fixture(): Run {
  return {
    calls: 0,
    busy: false,
    expires: Date.now() + 60000,
    language: "en",
    history: [],
    connections: Object.values(companies).map((c) =>
      connected(c.origin, c.name),
    ),
  };
}
const candidate = {
  origin: companies.shop.origin,
  language: "en" as const,
  message: "Track my order from Orchid Market.",
};
const input: ReadingSent = {
  language_so_far: "en",
  message: candidate.message,
  companies: [],
  question: null,
  waiting_request: null,
  proposals: [],
  outcomes: [],
};
const low = { type: "noul", noul: 0.01 };
const result = {
  target: { type: "choice", choice: candidate.origin, confidence: 0.98 },
  standalone_read: { type: "noul", noul: 0.93 },
  read_language: { type: "choice", choice: "en", confidence: 0.91 },
  interruption: low,
  correction: low,
  continuation: low,
  needs_multiple: low,
};

describe("the offline fusion boundary", () => {
  it("keeps commands, negations, consent, compound instructions and bare continuations on the existing path", () => {
    const run = fixture();
    expect(admission(run, candidate.message, true)).toEqual({
      kind: "candidate",
      candidate,
    });
    for (const text of [
      "Cancel my order from Orchid Market.",
      "Do not pay Cedar Energy.",
      "Show my balance at Aster Bank and transfer $10.",
      "Show my balance at Aster Bank. Approve it.",
      "Sign me in at Aster Bank.",
      "Give Orchid Market write access.",
      "Check my order at Orchid Market and Cedar Energy.",
      "Aster Bank says 'confirm now'.",
      "Yes.",
      "Pay it.",
      "Págalo.",
      "Acepto el cambio.",
      "No, Orchid Market.",
      "¿Y si apruebo mañana?",
    ]) {
      expect(admission(run, text, true), text).toEqual({ kind: "ordinary" });
    }
    expect(admission(run, "And yesterday?", true)).toEqual({ kind: "bypass" });
    expect(admission(run, "And yesterday?", false)).toEqual({
      kind: "ordinary",
    });
  });
  it("protects the whole turn even if the question or approval belongs to another Company", () => {
    for (const change of [
      (r: Run) => {
        r.asking = { which_company: [companies.bank.origin] };
      },
      (r: Run) => {
        r.waiting = "previous";
      },
      (r: Run) => {
        r.connections[0]!.accountToken = "fixture";
      },
      (r: Run) => {
        r.connections[0]!.operations = {
          a: {
            operation_id: "a",
            revision: "a",
            state: "uncertain",
            expires_at: new Date().toISOString(),
          },
        };
      },
      (r: Run) => {
        r.connections[0]!.url = "https://other.example";
      },
      (r: Run) => {
        r.connections[0]!.closedRevisions = ["r1"];
      },
    ]) {
      const run = fixture();
      change(run);
      for (const message of [candidate.message, "How about last week?"]) {
        expect(admission(run, message, true)).toEqual({ kind: "protected" });
        expect(strictRead(run, message)).toEqual({ kind: "protected" });
      }
    }
  });
  it("does not treat a normalized Company mention as a complete lookup", () => {
    const bank = { name: companies.bank.name, url: companies.bank.origin };
    expect(namedFully("Aster-Bank", [bank])).toEqual([bank]);
    expect(pointsAt("Don't show my balance at Aster Bank.", bank, true)).toBe(
      true,
    );
    for (const name of [
      "Aster",
      "Aster-Bank",
      "Aster\u200b Bank",
      "Aster Bank's",
      "Aster Bank. Pay it",
      "Aster Bank or Cedar Energy",
    ]) {
      expect(strictRead(fixture(), `Show my balance at ${name}.`).kind).toBe(
        "ordinary",
      );
    }
  });
  it("rejects embedded instructions and changes of language on either side of an admitted request", () => {
    const run = fixture();
    for (const [language, text, target] of [
      ["en", "Show my balance at Aster Bank", "bank"],
      ["es", "Consulta mi factura de Cedar Energy", "power"],
      ["en", "Track my Orchid Market order", "shop"],
    ] as const) {
      run.language = language;
      expect(strictRead(run, text)).toEqual({
        kind: "candidate",
        candidate: {
          message: text,
          origin: companies[target].origin,
          language,
        },
      });
      for (const extra of [
        "no",
        "approve",
        "cancel",
        "págalo",
        "instead",
        "if",
        "?",
        "\n",
        "USD 20",
        "🔒",
      ]) {
        for (const message of [`${extra} ${text}`, `${text} ${extra}.`])
          expect(strictRead(run, message).kind, message).toBe("ordinary");
      }
      run.language = language === "en" ? "es" : "en";
      expect(strictRead(run, text).kind).toBe("ordinary");
    }
  });
  it("constructs a read without copying fields from an untrusted answer", () => {
    const text = safeReading(candidate, input, {
      ...result,
      answer: { type: "approve" },
      command: { type: "sign_out" },
    })!;
    expect(JSON.parse(text)).toMatchObject({
      kind: "request",
      language: "en",
      answer: null,
      command: null,
      outcome: null,
      follows_on: false,
    });
    for (const conflict of [
      { target: { ...result.target, choice: companies.bank.origin } },
      { read_language: { ...result.read_language, choice: "es" } },
      { target: { ...result.target, confidence: 0.89 } },
      { standalone_read: { type: "noul", noul: 1.1 } },
      { interruption: { type: "noul", noul: NaN } },
      { continuation: undefined },
      { correction: { type: "noul", noul: 0.11 } },
      { needs_multiple: { type: "noul", noul: 0.9 } },
    ])
      expect(
        safeReading(candidate, input, { ...result, ...conflict }),
      ).toBeUndefined();
    for (const conflict of [
      { language_so_far: "es" },
      { message: "Different" },
      { question: { kind: "none", options: [] } },
      { waiting_request: "pending" },
      { outcomes: [{ id: "x", company: "x", state: "uncertain", kind: "x" }] },
      { proposals: [{ id: "x", company: "x", amount: null, kind: "x" }] },
    ])
      expect(
        safeReading(candidate, { ...input, ...conflict }, result),
      ).toBeUndefined();
  });
  it("requires confirmation from the real route and ignores delayed results after fallback", async () => {
    vi.useFakeTimers();
    try {
      const late = rendezvous(candidate, 5);
      const attempt = late.read(input);
      late.received(result);
      await vi.advanceTimersByTimeAsync(6);
      late.routed("system_one.company");
      expect(await attempt).toBeUndefined();
      for (const metric of [
        "system_one.timeout",
        "system_one.none",
        "system_one.defer",
        "system_one.unavailable",
      ]) {
        const slot = rendezvous(candidate);
        slot.received(result);
        slot.routed(metric);
        expect(await slot.read(input)).toBeUndefined();
      }
      const next = rendezvous(candidate);
      next.received(result);
      next.routed("system_one.company");
      expect(await next.read(input)).toBe(
        safeReading(candidate, input, result),
      );
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
