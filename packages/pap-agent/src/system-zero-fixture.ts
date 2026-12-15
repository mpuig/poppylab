/** A4 offline only. A reading hypothesis, never an instruction to a tool. */
import { namedFully, pointsAt } from "./company-names";
import { protectedRun, type admission } from "./fusion-fixture";
import { companies, type Company } from "./intelligence-fixture";
import type { Run } from "./runtime";

// Fixed catalog for this experiment. Do not derive capabilities from names.
const catalog = (Object.keys(companies) as Company[]).map((key) => ({
  key,
  url: companies[key].origin,
  name: companies[key].name,
}));
// The slot is captured, not deleted: a Company cannot split or join other words.
// Keep punctuation inside the message; plain() alone erases too much evidence.
const frames = {
  en: [
    /^(?:check|show|show me) my (balance|bill|invoice|order|delivery) (?:at|from|with) (.+)$/u,
    /^(?:check|show|show me|what's|how much is|where's|track) my (.+?) (balance|bill|invoice|order|delivery)$/u,
  ],
  es: [
    /^(?:consulta|enséñame|muéstrame|busca|dónde está|cuánto es) (?:mi|el|la) (saldo|factura|recibo|pedido|entrega) (?:en|de|con) (.+)$/u,
    /^qué (saldo) tengo en (.+)$/u,
  ],
} as const;
const topics: Record<Company, readonly string[]> = {
  bank: ["balance", "saldo"],
  power: ["bill", "invoice", "factura", "recibo"],
  shop: ["order", "delivery", "pedido", "entrega"],
};

export function strictRead(
  run: Run,
  message: string,
): ReturnType<typeof admission> {
  if (protectedRun(run)) return { kind: "protected" };
  return lookupFrame(run, message);
}

/** Syntax only. A5 uses this as an extra veto, never instead of account checks. */
export function lookupFrame(
  run: Pick<Run, "language" | "taskMemory">,
  message: string,
): ReturnType<typeof admission> {
  const skip = { kind: "ordinary" } as const;
  const language = run.language;
  if (
    (language !== "en" && language !== "es") ||
    message.length > 160 ||
    /[\p{C}\p{Zl}\p{Zp}]/u.test(message) ||
    run.taskMemory?.tasks.some(
      (t) => t.state !== "suspended" && t.companies.length > 1,
    )
  )
    return skip;
  let text = message
    .normalize("NFC")
    .toLowerCase()
    .trim()
    .replace(/ +/gu, " ")
    .replace(/[.?]$/u, "");
  if (language === "es") text = text.replace(/^¿/u, "");
  const first = frames[language][0].exec(text);
  const match = first ?? frames[language][1].exec(text);
  if (!match) return skip;
  const reverse = language === "en" && !first;
  const name = match[reverse ? 1 : 2]!;
  const topic = match[reverse ? 2 : 1]!;
  const targets = namedFully(name, catalog);
  const target = targets[0];
  if (
    targets.length !== 1 ||
    !target ||
    target.name.toLowerCase() !== name ||
    catalog.some((c) => c !== target && pointsAt(message, c)) ||
    !topics[target.key].includes(topic)
  )
    return skip;
  if (/^(?:track|where's|dónde está) /u.test(text) && target.key !== "shop")
    return skip;
  if (/^(?:how much is|cuánto es) /u.test(text) && target.key === "shop")
    return skip;
  return {
    kind: "candidate",
    candidate: { origin: target.url, language, message },
  };
}
