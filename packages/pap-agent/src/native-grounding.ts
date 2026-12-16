/** A narrow output boundary for Native quantitative observations. A model may
 * select an observation or ask for arithmetic. Its prose is never the proof. */
import { calculateTool, type Calculated } from "./calculate-tool";
import type { ApiTool } from "@poppy-lab/pap-client";
import { languageOf, type Language } from "./language";
import type { ToolResult } from "./model-conversation";
import { evidenceValues, retainedEvidence } from "./native-evidence";
import { numericClaims, supportedClaims } from "./native-numbers";
import type { Run, Turn } from "./run-types";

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

/** Do not promote a nested amount, identifier in a larger payload, or one
 * element of a vector to a standalone measurement without its context. */
function scalarObservation(results: readonly ToolResult[]) {
  if (results.length !== 1) return;
  const { tool, output } = results[0]!;
  if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(tool)) return;
  let value = output;
  if (
    output &&
    typeof output === "object" &&
    !Array.isArray(output) &&
    Object.getPrototypeOf(output) === Object.prototype
  ) {
    const keys = Reflect.ownKeys(output);
    if (keys.length !== 1 || typeof keys[0] !== "string") return;
    value = Object.getOwnPropertyDescriptor(output, keys[0])?.value;
  }
  if (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    evidenceValues(output).includes(value)
  )
    return { tool, value };
}

export const evidenceRule =
  "Never invent service data, limits or outcomes. Use the selected read for an explicit refresh. Earlier replies and summaries are not independent sources. For recall use only a previously observed value. For a hypothetical use calculate with observed or user-supplied operands (repeat an operand for doubling), and distinguish arithmetic from an unknown real-world conclusion.";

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
    const latest = selected && scalarObservation(selected.results);
    const words = copy[languageOf(run)];
    const claims = numericClaims(text);
    // Rich payloads need their units and field semantics. Do not flatten them
    // or replace their existing amount checks with a scalar comparison.
    const fresh =
      selected?.results.length && !latest
        ? selected.results.flatMap((r) => evidenceValues(r.output))
        : undefined;
    if (fresh && !calculations.length) {
      // Leave compound strings (e.g. an ISO date in a text-only report)
      // to their existing presentation checks, not a scalar comparison.
      if (!fresh.length && claims === null) return text;
      return supportedClaims(text, fresh) ? text : words.missing;
    }
    // An invalidated grant or compacted account turn must not silently
    // downgrade private recall to an unrestricted local answer.
    if (
      !selected &&
      !earlier.length &&
      !history.some((t) => t.accounts?.length)
    )
      return text;
    const prior = earlier
      .filter((f) => f.scalar && (!selected || f.origin === selected.origin))
      .flatMap((f) =>
        f.values.map((value) => ({ value, origin: f.origin, tool: f.tool })),
      );
    const rich = earlier.filter((f) => !f.scalar).flatMap((f) => f.values);
    if (
      !latest &&
      !prior.length &&
      rich.length &&
      !calculations.length &&
      supportedClaims(text, rich)
    )
      return text;
    const sources = latest ? [{ ...latest, origin: selected!.origin }] : prior;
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
      const operands = [
        ...(fresh ?? sources.map((s) => s.value)),
        ...(!fresh && !latest && !prior.length ? rich : []),
        ...(numericClaims(asked) ?? []),
      ];
      // Render the actual arithmetic, never a model-authored claim about what
      // it means. Do not let an invented operand become evidence via calculate.
      const literals = expression.match(/\d+/g) ?? [];
      if (
        "error" in value ||
        !value.exact ||
        value.currency ||
        !/^\d+(?: *[+*/-] *\d+)+$/.test(expression) ||
        !literals.length ||
        !literals.every(
          (n) => String(Number(n)) === n && operands.includes(Number(n)),
        )
      )
        return words.missing;
      return `${expression} = ${value.result}. ${words.math}`;
    }
    if (claims?.length === 0) return text;
    if (
      !claims ||
      !claims.length ||
      !supportedClaims(
        text,
        sources.map((s) => s.value),
      )
    )
      return words.missing;
    const matches = sources.filter((s) => s.value === claims[0]);
    const source = matches[0];
    if (
      !source ||
      new Set(claims).size !== 1 ||
      matches.some((s) => s.origin !== source.origin || s.tool !== source.tool)
    )
      return words.missing;
    // Labels are generated from the actual source, not inferred from the
    // model's wording. A past observation cannot masquerade as a refresh.
    return `${latest ? words.now : words.prior} ${new URL(source.origin).host} (${source.tool}): ${source.value}.`;
  }
  return { calculator, render };
}
