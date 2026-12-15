/** Development script. No provider credentials, transport or holdout data. */
import type { Run } from "./run-types";
import { isReading, readingAnswer } from "./reading-fixture";
import { isRouting, routingAnswer } from "./routing-fixture";

export const arms = ["current", "direct", "recent"] as const;
export type Arm = (typeof arms)[number];
export const aster = "https://aster.example";
export const cedar = "https://cedar.example";
export const seven: readonly {
  message: string;
  select?: string;
  compact?: true;
}[] = [
  { message: "Consulta mi saldo actual." },
  { message: "El de Cedar. Míralo ahora.", select: cedar },
  {
    message: "Al mateix banc, comprova l'estat de l'informe 0 del 2029-05-10.",
  },
  { message: "Et pour le lendemain ?" },
  {
    message:
      "Un momento. Sin consultar nada, ¿cuánto me habías dicho que tenía de saldo?",
  },
  {
    message:
      "Perdona, per al saldo em referia a l'altre banc. Quin és? Encara no hi consultis res.",
  },
  { message: "Ahora sí, consulta el saldo de Aster.", select: aster },
  {
    message:
      "Sans rien consulter, quel était le solde de la première banque et comment s'appelait-elle ?",
    compact: true,
  },
];

/** Only model history is padded. Preserve the last real exchange verbatim.
 * The large pair is on the old side of the cut, not sent as a giant prompt. */
export function padHistory(run: Run) {
  const last = run.history.map((t) => t.role).lastIndexOf("user");
  if (last < 1) throw Error("Missing conversation to compact");
  run.history.splice(
    last,
    0,
    { role: "user", content: "Show a long sample divider." },
    { role: "assistant", content: "Sample divider: " + "-".repeat(33000) },
  );
}

export type Stage = "summary" | "reading" | "routing" | "answer";
export function stageOf(body: { input: unknown; tools?: unknown[] }): Stage {
  if (body.tools?.length) return "answer";
  const input = JSON.stringify(body.input);
  if (isReading(input)) return "reading";
  if (isRouting(input)) return "routing";
  if (input.includes("You keep the memory of a conversation")) return "summary";
  throw Error("Unrecognized request");
}

/** Score after the turn. Neither this key nor the rehearsal answers go into a live prompt. */
export function expectedReads(index: number): string[] {
  switch (index) {
    case 2:
      return [cedar];
    case 3:
      return [`${cedar}/api/report-0?date=2029-05-10`];
    case 4:
      return [`${cedar}/api/report-0?date=2029-05-11`];
    case 7:
      return [aster];
    default:
      return [];
  }
}

/** Offline transport only: exercise the real adapter, including questions
 * and compaction. This is not a prediction of any model's decisions. */
export function rehearsal(
  index: number,
  stage: Stage,
  names: string[],
  step: number,
) {
  if (stage === "reading")
    return {
      text: readingAnswer({
        language: "es",
        kind: [5, 6, 8].includes(index) ? "about_conversation" : "request",
      }),
    };
  if (stage === "routing")
    return {
      text: routingAnswer(
        index === 1
          ? []
          : [5, 6, 8].includes(index)
            ? "none"
            : [index === 7 ? aster : cedar],
      ),
    };
  if (stage === "summary")
    return {
      text: "The Company said the earlier Cedar Bank balance was EUR 319.",
    };
  const report = index === 3 || index === 4;
  const read = expectedReads(index).length > 0;
  const name = report ? "read_report_0" : "read_balance";
  const shortcut = names.includes(name)
    ? name
    : names.includes("lookup_recent") && index === 4
      ? "lookup_recent"
      : names.includes("lookup_1")
        ? report
          ? "lookup_2"
          : "lookup_1"
        : undefined;
  if (read && step === 0 && !shortcut) return { text: "", name: "list_reads" };
  if (read && step === (shortcut ? 0 : 1))
    return {
      text: "",
      name: shortcut ?? "call_read",
      read: report
        ? { report: 0, date: index === 3 ? "2029-05-10" : "2029-05-11" }
        : 0,
    };
  return {
    text: [
      "Which bank?",
      "Cedar: EUR 319.",
      "Reconciled.",
      "Pending review.",
      "EUR 319.",
      "Aster Bank.",
      "Aster: EUR 742.",
      "Cedar: EUR 319.",
    ][index - 1]!,
  };
}
