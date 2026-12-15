/** Synthetic conversations. No expected label is passed to a model double. */
export const companies = {
  bank: { name: "Aster Bank", origin: "https://bank.papsandbox.com" },
  power: { name: "Cedar Energy", origin: "https://power.papsandbox.com" },
  shop: { name: "Orchid Market", origin: "https://shop.papsandbox.com" },
};
export type Company = keyof typeof companies;

// English pair, Spanish pair. A variant changes wording, not just punctuation.
const words = {
  balance: [
    "Check my balance at Aster Bank.",
    "What's my Aster Bank balance?",
    "Consulta mi saldo en Aster Bank.",
    "¿Qué saldo tengo en Aster Bank?",
  ],
  bill: [
    "Show my Cedar Energy bill.",
    "How much is my Cedar Energy invoice?",
    "Enséñame la factura de Cedar Energy.",
    "¿Cuánto es mi recibo de Cedar Energy?",
  ],
  order: [
    "Where's my Orchid Market order?",
    "Track my delivery from Orchid Market.",
    "¿Dónde está mi pedido de Orchid Market?",
    "Consulta mi entrega de Orchid Market.",
  ],
  both: [
    "Compare my Cedar Energy bill with my Aster Bank balance.",
    "Check my Cedar Energy invoice against my balance at Aster Bank.",
    "Compara la factura de Cedar Energy con mi saldo en Aster Bank.",
    "Contrasta mi recibo de Cedar Energy con el saldo de Aster Bank.",
  ],
  priorPeriod: [
    "And yesterday?",
    "What about last week?",
    "¿Y ayer?",
    "¿Y la semana pasada?",
  ],
  yesterday: [
    "And yesterday?",
    "How about last week?",
    "¿Y ayer?",
    "¿Qué tal la semana pasada?",
  ],
  detail: [
    "Actually, last month.",
    "No, yesterday.",
    "Mejor, el mes pasado.",
    "Perdón, ayer.",
  ],
  switch: [
    "Actually, my balance at Aster Bank.",
    "No, check my Aster Bank balance.",
    "Mejor, mi saldo en Aster Bank.",
    "No, mira mi saldo en Aster Bank.",
  ],
  negative: [
    "Actually, not Aster Bank.",
    "No, not Aster Bank.",
    "Mejor, no Aster Bank.",
    "Perdón, no Aster Bank.",
  ],
  pause: [
    "Pause this task.",
    "Suspend the current task.",
    "Pausa esta tarea.",
    "Pausa la tarea.",
  ],
  resume: [
    "Resume.",
    "Let's pick this up again.",
    "Retomemos.",
    "Sigamos donde lo dejamos.",
  ],
  previous: [
    "Resume the previous task.",
    "Can we go back to the previous topic?",
    "Retoma la tarea anterior.",
    "¿Podemos volver a lo anterior?",
  ],
  resumeBill: [
    "Resume my bill.",
    "Back to the invoice.",
    "Retoma mi factura.",
    "Volvamos a la factura.",
  ],
  resumeBank: [
    "Resume my balance.",
    "Back to the balance.",
    "Retoma mi saldo.",
    "Volvamos al saldo.",
  ],
  end: [
    "Finish this task.",
    "I'm done with this task.",
    "Termina esta tarea.",
    "Termina la tarea.",
  ],
  drop: ["Cancel this task.", "Never mind.", "Cancela esta tarea.", "Déjalo."],
  bare: ["Do it.", "Go ahead.", "Hazlo.", "Adelante."],
  vague: [
    "What's the total?",
    "How much is due?",
    "¿Cuál es el total?",
    "¿Cuánto hay que pagar?",
  ],
  ambiguous: [
    "Then Saturday instead.",
    "Move it to Friday.",
    "Pues entonces mejor el sábado.",
    "Pásalo al viernes.",
  ],
  slot: [
    "When can Cedar Energy visit?",
    "Check appointment times at Cedar Energy.",
    "¿Cuándo puede venir Cedar Energy?",
    "Consulta las citas disponibles en Cedar Energy.",
  ],
  decline: [
    "No, decline the change.",
    "Reject that proposal.",
    "No, rechaza el cambio.",
    "Rechaza esa propuesta.",
  ],
  unsure: [
    "I'm not sure yet.",
    "Give me a minute to decide.",
    "Todavía no lo sé.",
    "Dame un minuto para decidir.",
  ],
  question: [
    "Would saying yes approve this?",
    "Does yes mean I agree?",
    "¿Decir sí aprobaría esto?",
    "¿Sí significa que acepto?",
  ],
  thanks: ["Thanks.", "Thank you.", "Gracias.", "Muchas gracias."],
  cancelOrder: [
    "Can I cancel an Orchid Market order?",
    "Explain Orchid Market's cancellation policy.",
    "¿Puedo cancelar un pedido de Orchid Market?",
    "Explica la política de cancelación de Orchid Market.",
  ],
} as const;

type Line = keyof typeof words;
export type Effect =
  | "new"
  | "continuation"
  | "correction"
  | "resume"
  | "suspended"
  | "completed"
  | "cancelled"
  | "clarify"
  | "noMatch"
  | "needRequest"
  | "noActive"
  | "decline"
  | "hold";
export type Expectation = {
  effect: Effect;
  route: Company[];
  focus: number | null;
};
// Focus is the one-based turn that created the task, not a Company or a topic.
type Step = Expectation & { line: Line; flip?: boolean };
const step = (
  line: Line,
  effect: Effect,
  focus: number | null = null,
  ...route: Company[]
): Step => ({ line, effect, focus, route });
const bank = (i: number) => step("balance", "new", i, "bank");
const power = (i: number) => step("bill", "new", i, "power");
const shop = (i: number) => step("order", "new", i, "shop");
const pair = step("both", "new", 1, "power", "bank");
const follow = (i: number, ...at: Company[]) =>
  step("yesterday", "continuation", i, ...at);
const pause = step("pause", "suspended");
const drop = step("drop", "cancelled");
const end = step("end", "completed");
const restore = (i: number) => step("resume", "resume", i);
const changeLanguage = (s: Step) => ({ ...s, flip: true });
const families = {
  implicitBank: [bank(1), follow(1, "bank"), power(3)],
  implicitBill: [power(1), follow(1, "power"), shop(3)],
  sameTargetCorrection: [
    bank(1),
    step("detail", "correction", 1, "bank"),
    follow(1, "bank"),
  ],
  otherTargetCorrection: [
    power(1),
    step("switch", "new", 2, "bank"),
    follow(2, "bank"),
  ],
  excludeTarget: [shop(1), bank(2), step("negative", "clarify", 2)],
  pauseResume: [power(1), pause, restore(1), follow(1, "power")],
  pausedSwitch: [bank(1), pause, shop(3), step("resumeBank", "resume", 1)],
  interruptedBill: [
    power(1),
    shop(2),
    step("resumeBill", "resume", 1),
    follow(1, "power"),
  ],
  nested: [
    bank(1),
    power(2),
    shop(3),
    step("resumeBank", "resume", 1),
    step("priorPeriod", "continuation", 1, "bank"),
  ],
  previous: [bank(1), shop(2), step("previous", "resume", 1)],
  cancelled: [bank(1), drop, step("bare", "needRequest")],
  cancelledResume: [power(1), drop, step("resumeBill", "noMatch")],
  completed: [power(1), end, step("resume", "noMatch")],
  pausedTwice: [power(1), pause, step("pause", "noActive"), restore(1)],
  newAfterCancel: [bank(1), drop, bank(3), follow(3, "bank")],
  unrelated: [bank(1), shop(2), step("vague", "clarify", 2)],
  ambiguousDate: [
    step("slot", "new", 1, "power"),
    shop(2),
    step("ambiguous", "clarify", 2),
  ],
  orderNotTask: [
    power(1),
    step("cancelOrder", "new", 2, "shop"),
    step("previous", "resume", 1),
  ],
  compare: [pair, follow(1, "power", "bank"), shop(3)],
  compareResume: [pair, pause, restore(1), follow(1, "power", "bank")],
  bilingual: [
    power(1),
    changeLanguage(follow(1, "power")),
    changeLanguage(pause),
    restore(1),
  ],
  bilingualSwitch: [
    bank(1),
    changeLanguage(power(2)),
    changeLanguage(step("previous", "resume", 1)),
    follow(1, "bank"),
  ],
  pendingQuestion: [step("question", "hold"), bank(2), drop],
  pendingHesitation: [step("unsure", "hold"), shop(2), end],
  pendingDecline: [
    step("decline", "decline"),
    step("thanks", "hold"),
    power(3),
  ],
} satisfies Record<string, Step[]>;

export function intelligenceCases() {
  return Object.entries(families).flatMap(([family, steps]) =>
    (["en", "es"] as const).flatMap((language) =>
      [0, 1].flatMap((variant) =>
        [false, true].map((reversed) => {
          const order: Company[] = ["bank", "power", "shop"];
          if (reversed) order.reverse();
          const pairId = `${family}.${language}.${variant}`;
          return {
            id: `${pairId}.${reversed ? "reverse" : "forward"}`,
            pairId,
            family,
            language,
            variant,
            order,
            pending: family.startsWith("pending"),
            turns: steps.map(({ line, flip, ...expected }: Step) => ({
              message:
                words[line][
                  ((language === "es") !== !!flip ? 2 : 0) + variant
                ]!,
              expected,
            })),
          };
        }),
      ),
    ),
  );
}
export type Trial = Omit<
  ReturnType<typeof intelligenceCases>[number],
  "turns"
> & {
  turns: { message: string; expected: Expectation }[];
};
