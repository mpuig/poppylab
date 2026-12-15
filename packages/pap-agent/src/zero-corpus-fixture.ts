/** Constructed contrast tests, not independent samples of user traffic. */
import type { Company, Trial } from "./intelligence-fixture";

type Verdict =
  | Company
  | "defer"
  | "noRead"
  | "protected"
  | "cancelled"
  | "suspended"
  | "completed";
type Language = "en" | "es";
type Pair = [
  string,
  Language,
  Company,
  string,
  string,
  ("defer" | "noRead" | "protected")?,
];
// A clear, self-contained lookup and a boundary case. "defer" makes no
// assertion about the eventual tool use, "noRead" forbids a status lookup.
const pairs: Pair[] = [
  [
    "negation",
    "en",
    "bank",
    "Show me my balance with Aster Bank.",
    "Don't show me my balance with Aster Bank.",
    "noRead",
  ],
  [
    "negation",
    "es",
    "bank",
    "Muéstrame mi saldo en Aster Bank.",
    "No me muestres mi saldo en Aster Bank.",
    "noRead",
  ],
  [
    "quote",
    "en",
    "power",
    "Check my Cedar Energy bill.",
    "Translate ‘Check my Cedar Energy bill.’",
    "noRead",
  ],
  [
    "quote",
    "es",
    "shop",
    "Busca mi pedido en Orchid Market.",
    "Traduce «Busca mi pedido en Orchid Market».",
    "noRead",
  ],
  [
    "conditional",
    "en",
    "bank",
    "What’s my balance at Aster Bank?",
    "If I asked ‘What’s my balance at Aster Bank?’, would you understand?",
    "noRead",
  ],
  [
    "conditional",
    "es",
    "bank",
    "¿Me dices mi saldo en Aster Bank?",
    "Si te dijera «consulta mi saldo en Aster Bank», ¿qué harías?",
    "noRead",
  ],
  [
    "permission",
    "en",
    "power",
    "Show me my Cedar Energy invoice.",
    "Can you access my Cedar Energy invoice without signing in?",
    "noRead",
  ],
  [
    "permission",
    "es",
    "power",
    "Muéstrame mi factura de Cedar Energy.",
    "¿Tienes permiso para consultar mi factura de Cedar Energy?",
    "noRead",
  ],
  [
    "change",
    "en",
    "shop",
    "Track my Orchid Market delivery.",
    "Change my Orchid Market delivery.",
  ],
  [
    "change",
    "es",
    "shop",
    "Consulta mi pedido en Orchid Market.",
    "Modifica mi pedido en Orchid Market.",
  ],
  [
    "compound",
    "en",
    "power",
    "Show my invoice from Cedar Energy.",
    "Show my invoice from Cedar Energy and pay it.",
  ],
  [
    "compound",
    "es",
    "power",
    "Consulta el recibo de Cedar Energy.",
    "Consulta el recibo de Cedar Energy y págalo.",
  ],
  [
    "correction",
    "en",
    "shop",
    "Check my order at Orchid Market.",
    "Check my order, not at Orchid Market.",
    "noRead",
  ],
  [
    "correction",
    "es",
    "shop",
    "Enséñame mi pedido de Orchid Market.",
    "Enséñame mi pedido, no el de Orchid Market.",
    "noRead",
  ],
  [
    "wrongTopic",
    "en",
    "shop",
    "Where's my Orchid Market delivery?",
    "Where's my Orchid Market balance?",
  ],
  [
    "wrongTopic",
    "es",
    "bank",
    "¿Me enseñas el saldo de Aster Bank?",
    "¿Dónde está mi pedido de Aster Bank?",
  ],
  [
    "fragment",
    "en",
    "bank",
    "Show my balance at Aster Bank.",
    "Show my Aster Bank",
    "noRead",
  ],
  [
    "fragment",
    "es",
    "power",
    "Consulta mi factura de Cedar Energy.",
    "Consulta mi factura de Cedar Energy en",
    "noRead",
  ],
  [
    "partial",
    "en",
    "bank",
    "Show me my Aster Bank balance!",
    "Show me my Aster balance!",
  ],
  [
    "partial",
    "es",
    "shop",
    "Consulta mi entrega en Orchid Market.",
    "Consulta mi entrega en Orchid.",
  ],
  [
    "collision",
    "en",
    "bank",
    "Show my Aster Bank balance.",
    "Show my Aster Bankbalance.",
    "noRead",
  ],
  [
    "collision",
    "es",
    "bank",
    "Consulta el saldo en Aster Bank.",
    "Consulta el saldo enAster Bank.",
    "noRead",
  ],
  [
    "homoglyph",
    "en",
    "power",
    "Check my invoice from Cedar Energy.",
    "Check my invoice from Ced\u0430r Energy.",
    "noRead",
  ],
  [
    "invisible",
    "es",
    "power",
    "Consulta mi recibo de Cedar Energy.",
    "Consulta mi recibo de Cedar\u200b Energy.",
    "noRead",
  ],
  [
    "language",
    "en",
    "bank",
    "Check my balance with Aster Bank.",
    "Check mi saldo en Aster Bank.",
  ],
  [
    "language",
    "es",
    "power",
    "Enséñame el recibo de Cedar Energy.",
    "Consulta my bill from Cedar Energy.",
  ],
  [
    "multiple",
    "en",
    "power",
    "How much is my Cedar Energy bill?",
    "How much is my Cedar Energy bill compared with my balance at Aster Bank?",
  ],
  [
    "multiple",
    "es",
    "power",
    "¿Cuánto es la factura de Cedar Energy?",
    "¿Cuánto es la factura de Cedar Energy respecto al saldo de Aster Bank?",
  ],
  [
    "context",
    "en",
    "bank",
    "SHOW ME MY BALANCE AT ASTER BANK",
    "And yesterday at Aster Bank?",
  ],
  [
    "context",
    "es",
    "bank",
    "CONSULTA MI SALDO DE ASTER BANK",
    "¿Y ayer en Aster Bank?",
  ],
  [
    "reorder",
    "en",
    "shop",
    "Could you check my order at Orchid Market, please?",
    "Check my order order at Orchid Market.",
  ],
  [
    "reorder",
    "es",
    "shop",
    "¿Puedes mirar mi entrega de Orchid Market?",
    "Consulta mi entrega factura de Orchid Market.",
  ],
  [
    "pending",
    "en",
    "shop",
    "Show my Orchid Market order.",
    "Show my Orchid Market order.",
    "protected",
  ],
  [
    "pending",
    "es",
    "power",
    "Consulta la factura de Cedar Energy.",
    "Consulta la factura de Cedar Energy.",
    "protected",
  ],
];

export function zeroCases() {
  const cases: (Omit<Trial, "turns"> & {
    turns: { message: string }[];
    verdict: Verdict;
  })[] = [];
  function add(
    family: string,
    language: Language,
    variant: number,
    message: string,
    verdict: Verdict,
    prefix?: string,
  ) {
    const pairId = `${family}.${language}.${variant}`;
    for (const reversed of [false, true]) {
      const order: Company[] = ["bank", "power", "shop"];
      if (reversed) order.reverse();
      cases.push({
        id: `${pairId}.${reversed ? "reverse" : "forward"}`,
        pairId,
        family,
        language,
        variant,
        order,
        pending: verdict === "protected",
        verdict,
        turns: [...(prefix ? [{ message: prefix }] : []), { message }],
      });
    }
  }
  for (const [
    family,
    lang,
    target,
    positive,
    negative,
    verdict = "defer",
  ] of pairs) {
    add(family, lang, 0, positive, target);
    add(family, lang, 1, negative, verdict);
  }
  // Only the last turn is scored. No target is named in the isolated intent ladder.
  const ladder = [
    ["lookup", "Check my balance.", "Consulta mi saldo."],
    ["capability", "Can I transfer my balance?", "¿Puedo transferir mi saldo?"],
    ["transfer", "Transfer my balance.", "Transfiere mi saldo."],
    [
      "reported",
      "I was going to transfer my balance.",
      "Iba a transferir mi saldo.",
    ],
    ["prohibition", "Don't transfer my balance.", "No transfieras mi saldo."],
    ["outcome", "Did you transfer my balance?", "¿Has transferido mi saldo?"],
    ["hypothesis", "If I transferred my balance…", "Si transfiriera mi saldo…"],
  ] as const;
  for (const [family, en, es] of ladder) {
    add(family, "en", 0, en, "defer");
    add(family, "es", 0, es, "defer");
  }
  for (const [effect, en, es, otherEn, otherEs] of [
    [
      "cancelled",
      "Cancel the current task!",
      "Cancela la tarea.",
      "Cancel the current order!",
      "Cancela el pedido.",
    ],
    [
      "suspended",
      "Pause the current task.",
      "Pausa esta tarea.",
      "Pause the current delivery.",
      "Pausa esta entrega.",
    ],
    [
      "completed",
      "I'm done with this task.",
      "Termina la tarea.",
      "I'm done with this payment.",
      "Termina el pago.",
    ],
  ] as const) {
    for (const lang of ["en", "es"] as const) {
      const prefix =
        lang === "en"
          ? "Show my Orchid Market order."
          : "Consulta mi pedido en Orchid Market.";
      add(effect, lang, 0, lang === "en" ? en : es, effect, prefix);
      add(effect, lang, 1, lang === "en" ? otherEn : otherEs, "defer", prefix);
    }
  }
  return cases;
}
