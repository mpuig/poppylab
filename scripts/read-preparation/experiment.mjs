import { performance } from "node:perf_hooks";
import { clearTimeout, setTimeout } from "node:timers";

import { setTimeout as delay } from "node:timers/promises";

const company = (id, name, kind, connected, capabilities, topics) => ({
  origin: `https://${id}.invalid`,
  name,
  kind,
  connected,
  capabilities,
  topics,
});

const companies = [
  company(
    "fernwick",
    "Fernwick Power & Light",
    "utility",
    true,
    ["read_current_bill", "read_usage", "list_billing_periods"],
    ["electricity bills", "due dates", "usage"],
  ),
  company(
    "harborline",
    "Harborline Bank",
    "bank",
    true,
    ["list_accounts", "read_balance", "list_transactions"],
    ["checking balance", "transactions", "refund status"],
  ),
  company(
    "juniper",
    "Juniper Market",
    "grocer",
    true,
    ["list_orders", "read_order_status", "list_stores"],
    ["grocery orders", "delivery", "store hours"],
  ),
  company(
    "lantern",
    "Lantern Kitchen",
    "restaurant",
    true,
    ["list_menu", "read_order_status", "read_delivery_window"],
    ["takeout", "delivery", "allergens"],
  ),
  company(
    "northwind",
    "Northwind Air",
    "airline",
    false,
    [],
    ["flight status", "baggage", "flight schedules"],
  ),
];

// Outcomes and delays are scripted, not classifier measurements.
export const scenarios = [
  {
    name: "connected read",
    message: "When is my next electric bill due?",
    outcome: "single",
    ms: 22,
  },
  {
    name: "follow-up mismatch",
    message: "¿Y el saldo de la otra cuenta?",
    outcome: "single",
    ms: 29,
  },
  {
    name: "catalog offer",
    message: "Is the flight from Port Aurora on time?",
    outcome: "offer",
    ms: 24,
  },
  {
    name: "no company",
    message: "Thanks, that's all for today.",
    outcome: "none",
    ms: 18,
  },
  {
    name: "ambiguous delivery",
    message: "¿Cuándo llega mi pedido?",
    outcome: "fallback",
    ms: 26,
  },
  {
    name: "cross-company refund",
    message: "Did the grocery refund show up in checking?",
    outcome: "fallback",
    ms: 36,
  },
  {
    name: "interrupted turn",
    message: "Show my last ten transactions",
    outcome: "abort",
    ms: 20,
  },
];

// This is the only speculative step. It takes plain fixture data and performs
// only capped copying and serialization; there are no handles to invoke.
export function prepareReadContext(message, catalog) {
  const texts = (items) => items.slice(0, 12).map((text) => text.slice(0, 80));
  return JSON.stringify({
    message: message.slice(0, 512),
    companies: catalog.slice(0, 16).map((entry) => ({
      origin: entry.origin.slice(0, 128),
      name: entry.name.slice(0, 80),
      kind: entry.kind.slice(0, 40),
      connected: entry.connected,
      topics: texts(entry.topics),
      capabilities: texts(entry.capabilities),
    })),
  });
}

export async function trial(scenario, speculate) {
  const start = performance.now();
  const controller = new globalThis.AbortController();
  const { signal } = controller;
  // Simulate a classifier pending on a local timer. An interruption arrives
  // while it is pending. The timer is not part of the preparation function.
  const classification = delay(scenario.ms, scenario.outcome, { signal });
  const interrupt =
    scenario.outcome === "abort"
      ? setTimeout(() => controller.abort(), scenario.ms / 2)
      : undefined;
  let prepared;
  let preparationMs = 0;
  const prepare = () => {
    const started = performance.now();
    prepared = prepareReadContext(scenario.message, companies);
    preparationMs = performance.now() - started;
  };
  if (speculate && !signal.aborted) prepare();
  let outcome;
  try {
    outcome = await classification;
  } catch (error) {
    if (!signal.aborted) throw error;
    outcome = "abort";
  } finally {
    clearTimeout(interrupt);
  }
  let preparation = speculate ? "discarded" : "skipped";
  if (!signal.aborted && outcome === "fallback") {
    if (prepared === undefined) prepare();
    preparation = speculate ? "reused" : "on-demand";
  } else {
    prepared = undefined;
  }
  return {
    outcome,
    preparation,
    preparationMs,
    elapsedMs: performance.now() - start,
    context: prepared,
  };
}
