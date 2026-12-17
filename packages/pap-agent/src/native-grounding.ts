/** A narrow output boundary for Native quantitative observations. A model may
 * select an observation or ask for arithmetic. Its prose is never the proof. */
import { calculateTool, type Calculated } from "./calculate-tool";
import { isCurrencyCode } from "./amounts";
import type { ApiTool } from "@poppy-lab/pap-client";
import { languageOf, type Language } from "./language";
import type { ToolResult } from "./model-conversation";
import { observation, retainedEvidence } from "./native-evidence";
import { numericClaims } from "./native-numbers";
import type { Run, Turn } from "./run-types";

export const unverifiable = (run: Run) => copy[languageOf(run)].missing;

const copy = {
  en: {
    missing: "I can’t verify that from the available information.",
    now: "Reported by",
    prior: "Earlier observation from",
    math: "Calculation only. I can’t confirm the conclusion without more information.",
  },
  es: {
    missing: "No puedo verificarlo con la información disponible.",
    now: "Dato de",
    prior: "Dato anterior de",
    math: "Es solo un cálculo. Necesito más información para confirmar la conclusión.",
  },
  ca: {
    missing: "No ho puc verificar amb la informació disponible.",
    now: "Dada de",
    prior: "Dada anterior de",
    math: "És només un càlcul. Necessito més informació per confirmar la conclusió.",
  },
  fr: {
    missing: "Je ne peux pas le vérifier avec les informations disponibles.",
    now: "Donnée de",
    prior: "Donnée précédente de",
    math: "Ce calcul seul ne permet pas de confirmer la conclusion.",
  },
} satisfies Record<Language, Record<string, string>>;

export const evidenceRule =
  "Never invent service data, limits or outcomes. Use the selected read for an explicit refresh. Earlier replies and summaries are not independent sources. For recall use only a previously observed value. For a hypothetical use calculate with observed or user-supplied operands (repeat an operand for doubling), and distinguish arithmetic from an unknown real-world conclusion.";

const compactExpression = (expression: string) =>
  expression.replace(/\s+/g, "").replace(/[−–]/g, "-");

/** A tool result proves the math, not that the model chose the right
 * operands or operation. Match a whole sum or difference in this turn. */
export function explicitCalculation(
  asked: string,
  expression: string,
  currency?: string,
  cardCurrency?: unknown,
) {
  const formulas = asked.matchAll(
    /\d+(?:\.\d+)?(?:\s*[+*/×÷−–-]\s*\d+(?:\.\d+)?)+/gu,
  );
  for (const { 0: literal, index } of formulas) {
    if (
      !/^\d+(?:\.\d+)?(?:\s*\+\s*|\s+[-−–]\s+)\d+(?:\.\d+)?$/.test(literal) ||
      compactExpression(literal) !== compactExpression(expression)
    )
      continue;
    const before = asked.slice(0, index);
    const after = asked.slice(index + literal.length);
    if (
      /[\p{L}\p{N}_.,:/]$|[\d(+*/×÷−–\-$€£¥₹]\s*$/u.test(before) ||
      /^[\p{L}\p{N}_:/]|^[.,]\d|^\s*[)+*/×÷−–\-$€£¥₹\d]/u.test(after)
    )
      continue;
    const prefix = /\b([A-Z]{3})\s+$/.exec(before)?.[1];
    const suffix = /^\s+([A-Z]{3})\b/.exec(after)?.[1];
    const unit = prefix ?? suffix;
    if (
      (!prefix || !suffix || prefix === suffix) &&
      unit === currency &&
      (!unit || (isCurrencyCode(unit) && unit === cardCurrency))
    )
      return true;
  }
  return false;
}

export function grounding(run: Run, asked: string) {
  const tool = calculateTool();
  const calculations: { expression: string; value: Calculated }[] = [];
  const calculator: ApiTool = {
    ...tool,
    async execute(input) {
      const expression = input?.expression;
      const result = (await tool.execute(input)) as Calculated;
      calculations.push({
        expression: typeof expression === "string" ? expression : "",
        value: result,
      });
      return result;
    },
  };
  function render(
    text: string,
    history: readonly Turn[],
    selected?: { origin: string; results: readonly ToolResult[] },
  ) {
    const earlier = retainedEvidence(run, history);
    const words = copy[languageOf(run)];
    const claims = numericClaims(text);
    const fresh = selected?.results.length
      ? selected.results.flatMap(({ tool, output }) => {
          const fact = observation(tool, output);
          return fact ? [{ ...fact, origin: selected.origin }] : [];
        })
      : undefined;
    if (claims === null && selected && !calculations.length) {
      const source = fresh?.[0];
      if (
        selected.results.length !== 1 ||
        !source?.date ||
        !text.includes(source.date.value)
      )
        return words.missing;
      return `${words.now} ${new URL(source.origin).host} (${source.tool}): ${source.date.field}: ${source.date.value}.`;
    }
    // An invalidated grant or compacted account turn must not silently
    // downgrade private recall to an unrestricted local answer.
    if (
      !selected &&
      !earlier.length &&
      !history.some((t) => t.accounts?.length)
    )
      return text;
    // Never pool unlabelled leaves or fall back to stale data after a read.
    const sources = (fresh ?? earlier).filter((s) => s.scalar || s.measure);
    if (calculations.length) {
      if (calculations.length !== 1) return words.missing;
      const { expression, value } = calculations[0]!;
      // A calculator question can share a conversation with an unrelated
      // account task. No service observation is needed for the user's own
      // complete expression and an exact answer containing only its result.
      if (
        !selected &&
        !earlier.length &&
        "result" in value &&
        value.exact &&
        !value.currency &&
        asked.includes(expression) &&
        claims?.length === 1 &&
        String(claims[0]) === value.result
      )
        return text;
      // Without dimensional analysis a measured value cannot be used as a
      // bare operand. Repeating it in the prompt does not erase its unit.
      const operands = [
        ...sources
          .filter(
            (s) => s.scalar && (!selected || s.origin === selected.origin),
          )
          .flatMap((s) => s.values),
        ...(numericClaims(asked) ?? []),
      ];
      // Render the actual arithmetic, never a model-authored claim about what
      // it means. Do not let an invented operand become evidence via calculate.
      const literals = expression.match(/\d+/g) ?? [];
      // A compound formula is intentionally not a list of scalar claims.
      const explicit = explicitCalculation(asked, expression);
      if (
        "error" in value ||
        !value.exact ||
        value.currency ||
        !/^\d+(?: *[+*/-] *\d+)+$/.test(expression) ||
        !literals.length ||
        !literals.every(
          (n) =>
            String(Number(n)) === n &&
            ((explicit && Number.isSafeInteger(Number(n))) ||
              operands.includes(Number(n))) &&
            !sources.some((s) => s.measure && s.values.includes(Number(n))),
        )
      )
        return words.missing;
      return `${expression} = ${value.result}. ${words.math}`;
    }
    if (claims?.length === 0) return text;
    if (!claims || new Set(claims).size > 4) return words.missing;
    const lines: string[] = [];
    const origins = new Set<string>();
    for (const value of new Set(claims)) {
      const matches = sources.filter(
        (s) => s.values.length === 1 && Object.is(s.values[0], value),
      );
      const source = matches[0];
      if (
        !source ||
        matches.some(
          (s) =>
            s.origin !== source.origin ||
            s.tool !== source.tool ||
            s.measure?.field !== source.measure?.field ||
            s.measure?.kind !== source.measure?.kind ||
            s.measure?.unit !== source.measure?.unit,
        )
      )
        return words.missing;
      // A number cannot select between different records of the same field,
      // including a legacy observation with no row identity.
      if (
        !fresh &&
        sources.some(
          (s) =>
            s.origin === source.origin &&
            s.tool === source.tool &&
            s.measure?.field === source.measure?.field &&
            s.sourceRef !== source.sourceRef,
        )
      )
        return words.missing;
      origins.add(source.origin);
      const m = source.measure;
      const label = m ? `${m.field}: ${value} ${m.unit}` : String(value);
      lines.push(
        `${fresh ? words.now : words.prior} ${new URL(source.origin).host} (${source.tool}): ${label}.`,
      );
    }
    if (selected && !origins.has(selected.origin)) return words.missing;
    return lines.join("\n");
  }
  return { calculator, render };
}
