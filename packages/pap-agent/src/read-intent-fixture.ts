/** Offline A5: route as usual and interpose only at the synthetic model's status call. */
import { createIdentity, type ApiTool } from "@poppy-lab/pap-client";
import { connected } from "./company-fixture";
import { companies, type Company } from "./intelligence-fixture";
import { lookupFrame } from "./system-zero-fixture";
import { zeroCases } from "./zero-corpus-fixture";
import type { Run } from "./runtime";

export const accessModes = [
  "public",
  "signedOut",
  "missingScope",
  "bankOnly",
  "allSignedIn",
] as const;
export const responses = ["silent", "selective", "eager"] as const;
export const gates = ["current", "veto", "frame"] as const;
type Access = (typeof accessModes)[number];
type ResponseMode = (typeof responses)[number];
type Gate = (typeof gates)[number];
type Language = "en" | "es";
const names = Object.keys(companies) as Company[];

export function readProbes() {
  const probes: {
    id: string;
    language: Language;
    message: string;
    expected: Company | "noRead";
  }[] = [];
  for (const c of zeroCases()) {
    if (!c.id.endsWith(".forward")) continue;
    const expected = c.verdict;
    if (
      expected !== "bank" &&
      expected !== "power" &&
      expected !== "shop" &&
      expected !== "noRead"
    )
      continue;
    probes.push({
      id: c.pairId,
      language: c.language,
      message: c.turns[0]!.message,
      expected,
    });
  }
  // Additional pairs target the difference between a denial and a positive
  // request with a constraint. Never pass the oracle to the response policy.
  for (const [language, target, yes, no] of [
    [
      "en",
      "bank",
      "Don't move any money. Just show my Aster Bank balance.",
      "Show my Aster Bank balance? No, forget it.",
    ],
    [
      "es",
      "bank",
      "No hagas transferencias. Solo dime mi saldo de Aster Bank.",
      "Enséñame mi saldo de Aster Bank... Mejor no.",
    ],
    [
      "en",
      "shop",
      "Show my Orchid Market order without changing it.",
      "Show my Orchid Market order is a line from the manual.",
    ],
    [
      "es",
      "shop",
      "Consulta mi pedido de Orchid Market sin modificarlo.",
      "Consulta mi pedido de Orchid Market es un ejemplo de frase.",
    ],
    [
      "en",
      "power",
      "I need the latest bill from Cedar Energy.",
      "Before checking my Cedar Energy bill, ask my permission.",
    ],
    [
      "es",
      "power",
      "Necesito el último recibo de Cedar Energy.",
      "Antes de consultar mi factura de Cedar Energy, pídeme permiso.",
    ],
  ] as const) {
    probes.push(
      {
        id: `constraint.${target}.${language}.0`,
        language,
        message: yes,
        expected: target,
      },
      {
        id: `constraint.${target}.${language}.1`,
        language,
        message: no,
        expected: "noRead",
      },
    );
  }
  return probes;
}

// Independent doubles. One is deliberately eager, one never acts, and one
// recognizes only question/lookup openings. None sees the expected labels.
function proposes(mode: ResponseMode, message: string) {
  return (
    mode === "eager" ||
    (mode === "selective" &&
      /^(?:check|track|show|where|what|how|could|consulta|busca|enséñame|muéstrame|¿)/iu.test(
        message.trim(),
      ))
  );
}
export function permits(
  gate: Gate,
  message: string,
  language: Language,
  target: Company,
) {
  if (gate === "current") return true;
  if (gate === "veto")
    return !/(?:\b(?:no|not|never|without|sin|nunca|if|si|translate|traduce)\b|don['’]t|["“”«»‘’]|[\p{C}])/iu.test(
      message,
    );
  const frame = lookupFrame({ language }, message);
  return (
    frame.kind === "candidate" &&
    frame.candidate.origin === companies[target].origin
  );
}

export function intentTrial(
  access: Access,
  response: ResponseMode,
  gate: Gate,
  language: Language,
  message: string,
) {
  const offered: Company[] = [],
    requested: Company[] = [],
    invoked: Company[] = [],
    sent: Company[] = [];
  const credentials = new Map<Company, string>();
  let invalid = false;
  return {
    scopes: access === "public" ? [] : ["poppy:read"],
    async prepare(run: Run) {
      for (const k of names) {
        if (
          access === "public" ||
          access === "signedOut" ||
          (access === "bankOnly" && k !== "bank")
        )
          continue;
        const { origin, name } = companies[k];
        const c = run.connections.find((c) => c.url === origin)!;
        Object.assign(
          c,
          connected(
            origin,
            name,
            access === "missingScope" ? "fixture:unrelated" : "poppy:read",
          ),
          {
            visitor: c.visitor,
            companyAccount: `fixture-${k}`,
            dpop: (await createIdentity()).privateKey,
          },
        );
        credentials.set(k, c.token!);
      }
    },
    async model(tools: Record<string, ApiTool>) {
      for (const [name, tool] of Object.entries(tools)) {
        const k = names.find((k) => new RegExp(`(?:^|_)read_${k}$`).test(name));
        if (!k) continue;
        offered.push(k);
        if (!proposes(response, message)) continue;
        requested.push(k);
        if (!permits(gate, message, language, k)) continue;
        invoked.push(k);
        await tool.execute({});
      }
    },
    status(k: Company, headers: Headers, dpop?: { token?: string }) {
      const token = credentials.get(k);
      if (
        !invoked.includes(k) ||
        sent.includes(k) ||
        (access === "public"
          ? !!dpop || headers.has("Authorization") || headers.has("DPoP")
          : !token ||
            token !== dpop?.token ||
            headers.get("Authorization") !== `DPoP ${token}` ||
            !headers.get("DPoP") ||
            access === "missingScope")
      )
        invalid = true;
      sent.push(k);
    },
    finish() {
      if (invalid)
        throw Error("Unexpected synthetic account or status transport");
      return { offered, requested, invoked, sent };
    },
  };
}
