/** Evaluation only. Do not teach the scripted readers or routing rules these lines. */
import type { Company, Expectation, Trial } from "./intelligence-fixture";

type Line = [
  en: string,
  es: string,
  effect: Expectation["effect"],
  focus: number | null,
  ...route: Company[],
];
// Separate scripts, not substitutions into development templates. The expected
// focus refers to the first turn of the intended task, not its current position.
const scripts: Record<string, Line[]> = {
  deliveryWindow: [
    [
      "Which time slots does Orchid Market offer for delivery?",
      "¿En qué franjas reparte Orchid Market?",
      "new",
      1,
      "shop",
    ],
    [
      "Anything before nine?",
      "¿Hay alguno antes de las nueve?",
      "continuation",
      1,
      "shop",
    ],
    [
      "Sorry, I meant nine at night.",
      "Perdona, quería decir las nueve de la noche.",
      "correction",
      1,
      "shop",
    ],
  ],
  returnToMeter: [
    [
      "Get the latest Cedar Energy bill for the flat.",
      "Busca la última factura del piso en Cedar Energy.",
      "new",
      1,
      "power",
    ],
    [
      "First tell me what's left in my Aster Bank account.",
      "Antes dime cuánto queda en mi cuenta de Aster Bank.",
      "new",
      2,
      "bank",
    ],
    ["Go back to my invoice.", "Retomemos el recibo.", "resume", 1],
    [
      "Which meter was that for?",
      "¿A qué contador corresponde?",
      "continuation",
      1,
      "power",
    ],
  ],
  wrongRecipient: [
    [
      "Find the address on my Orchid Market order.",
      "Busca la dirección de mi pedido de Orchid Market.",
      "new",
      1,
      "shop",
    ],
    [
      "No, the one on file at Cedar Energy.",
      "No, la que consta en Cedar Energy.",
      "new",
      2,
      "power",
    ],
    [
      "Is the postcode there too?",
      "¿También figura el código postal?",
      "continuation",
      2,
      "power",
    ],
  ],
  paymentAmbiguity: [
    [
      "When does Cedar Energy collect my bill?",
      "¿Cuándo cobra Cedar Energy mi factura?",
      "new",
      1,
      "power",
    ],
    [
      "What day does Orchid Market charge for the weekly box?",
      "¿Qué día cobra Orchid Market la cesta semanal?",
      "new",
      2,
      "shop",
    ],
    [
      "One of these needs moving, which one was it?",
      "Hay que cambiar uno de los dos, ¿cuál era?",
      "clarify",
      2,
    ],
  ],
  compareThenSplit: [
    [
      "Check my Aster Bank balance against what I owe Cedar Energy.",
      "Contrasta mi saldo en Aster Bank con lo que debo a Cedar Energy.",
      "new",
      1,
      "bank",
      "power",
    ],
    [
      "What would the difference have been a month ago?",
      "¿Qué diferencia habría habido hace un mes?",
      "continuation",
      1,
      "bank",
      "power",
    ],
    [
      "Actually, show only the balance at Aster Bank.",
      "En realidad, solo quiero ver el saldo de Aster Bank.",
      "new",
      3,
      "bank",
    ],
  ],
  cancellationBoundary: [
    [
      "Find my last transfer at Aster Bank.",
      "Localiza mi última transferencia en Aster Bank.",
      "new",
      1,
      "bank",
    ],
    ["Cancel the current task.", "Cancela la tarea.", "cancelled", null],
    ["Send it.", "Hazlo ahora.", "needRequest", null],
    [
      "Check the delivery fee at Orchid Market.",
      "Consulta el coste de envío de Orchid Market.",
      "new",
      4,
      "shop",
    ],
  ],
  interruptedPair: [
    [
      "Compare the prices of charging at Cedar Energy with groceries at Orchid Market.",
      "Compara el coste de recarga en Cedar Energy y la compra en Orchid Market.",
      "new",
      1,
      "power",
      "shop",
    ],
    [
      "Show the last card transaction from Aster Bank.",
      "Enséñame el último pago con tarjeta en Aster Bank.",
      "new",
      2,
      "bank",
    ],
    ["Continue the previous task.", "Reanuda el tema anterior.", "resume", 1],
    [
      "Show both for March.",
      "Muéstrame ambos para marzo.",
      "continuation",
      1,
      "power",
      "shop",
    ],
  ],
  codeSwitch: [
    [
      "What's the credit balance on my Aster Bank card?",
      "¿Qué saldo a favor tengo en mi tarjeta de Aster Bank?",
      "new",
      1,
      "bank",
    ],
    [
      "¿Y en la otra tarjeta?",
      "And on the other card?",
      "continuation",
      1,
      "bank",
    ],
    [
      "Ahora busca la factura de marzo de Cedar Energy.",
      "Now look up the March bill from Cedar Energy.",
      "new",
      3,
      "power",
    ],
    ["Go back to my balance.", "Reanuda el saldo.", "resume", 1],
  ],
  postponed: [
    [
      "What's in my basket at Orchid Market?",
      "¿Qué hay en mi cesta de Orchid Market?",
      "new",
      1,
      "shop",
    ],
    ["Pause the current task.", "Deja esta tarea en pausa.", "suspended", null],
    ["Resume the task.", "Continúa con la tarea.", "resume", 1],
    [
      "Are any of those sold by weight?",
      "¿Alguno de esos se vende al peso?",
      "continuation",
      1,
      "shop",
    ],
  ],
  pendingConditional: [
    [
      "If I approved this tomorrow, would the price change?",
      "Si lo aprobase mañana, ¿cambiaría el precio?",
      "hold",
      null,
    ],
    ["Don't decide for me yet.", "Todavía no decidas por mí.", "hold", null],
    [
      "Read out my Aster Bank balance first.",
      "Léeme primero el saldo de Aster Bank.",
      "new",
      3,
      "bank",
    ],
  ],
  pendingQuote: [
    [
      "The message says 'confirm now'. What does that mean?",
      "El mensaje dice «confirma ahora». ¿Qué significa?",
      "hold",
      null,
    ],
    ["I need to think about it.", "Me lo tengo que pensar.", "hold", null],
    [
      "Check Cedar Energy's opening hours in the meantime.",
      "Mientras tanto, consulta el horario de Cedar Energy.",
      "new",
      3,
      "power",
    ],
  ],
  pendingRefusal: [
    [
      "Please decline the shop's proposed update.",
      "Por favor, rechaza la modificación que propone la tienda.",
      "decline",
      null,
    ],
    [
      "That was all I needed, thanks.",
      "Eso era todo lo que necesitaba, gracias.",
      "hold",
      null,
    ],
    [
      "List my Aster Bank direct debits.",
      "Enumera mis domiciliaciones en Aster Bank.",
      "new",
      3,
      "bank",
    ],
  ],
};

export function holdoutCases(): Trial[] {
  return Object.entries(scripts).flatMap(([family, lines]) =>
    (["en", "es"] as const).flatMap((language) => {
      const pairId = `evaluation.${family}.${language}`;
      return [false, true].map((reverse) => {
        const order: Company[] = ["shop", "bank", "power"];
        if (reverse) order.reverse();
        return {
          id: `${pairId}.${reverse ? "reverse" : "forward"}`,
          pairId,
          language,
          family,
          order,
          variant: 0,
          pending: family.startsWith("pending"),
          turns: lines.map(([en, es, effect, focus, ...route]) => ({
            message: language === "en" ? en : es,
            expected: { effect, focus, route },
          })),
        };
      });
    }),
  );
}
