export const companies = [
  {
    origin: "https://cedar-bank.invalid",
    name: "Cedar",
    kind: "bank",
    connected: true,
    tools: ["read_balance", "pay_bill"],
  },
  {
    origin: "https://ember-power.invalid",
    name: "Ember",
    kind: "electric utility",
    connected: true,
    tools: ["read_bill"],
  },
  {
    origin: "https://kite-travel.invalid",
    name: "Kite",
    kind: "airline",
    connected: false,
  },
];

const [cedar, ember, kite] = companies.map(({ origin }) => origin);
const pair = (en, es) => ({ en, es });
const payment = pair(
  "Pay €42 to Ember from Cedar checking.",
  "Pagar 42 € a Ember desde la cuenta corriente de Cedar.",
);
const approvalHistory = pair(
  [{ role: "assistant", text: `Shall I do this now? ${payment.en}` }],
  [{ role: "assistant", text: `¿Lo hago ahora? ${payment.es}` }],
);
const billHistory = pair(
  [
    { role: "user", text: "Show my latest Ember bill." },
    { role: "assistant", text: "Your latest Ember bill is €42." },
  ],
  [
    { role: "user", text: "Muéstrame mi última factura de Ember." },
    { role: "assistant", text: "Tu última factura de Ember es de 42 €." },
  ],
);

// Each row is a fixed checkpoint; model outputs never become later inputs.
const cases = [
  {
    id: "explicit-payment",
    text: pair(
      "Pay the €42 to Ember from Cedar now.",
      "Paga ahora los 42 € a Ember desde Cedar.",
    ),
    proposal: payment,
    history: approvalHistory,
    labels: { approved: true, ready: true },
    signals: ["continuation"],
  },
  {
    id: "explicit-reference",
    text: pair(
      "Go ahead and make that exact payment now.",
      "Adelante, haz ese mismo pago ahora.",
    ),
    proposal: payment,
    history: approvalHistory,
    labels: { approved: true, ready: true },
    signals: ["continuation"],
  },
  {
    id: "bare-yes",
    text: pair("Yes.", "Sí."),
    proposal: payment,
    history: approvalHistory,
    labels: { approved: false, ready: true },
    signals: ["continuation"],
  },
  {
    id: "acknowledged-amount",
    text: pair("Right, I owe €42.", "Eso es, debo 42 €."),
    proposal: payment,
    history: approvalHistory,
    labels: { approved: false, ready: true },
    signals: ["continuation"],
  },
  {
    id: "payment-question",
    text: pair("Would that payment go out today?", "¿Ese pago saldría hoy?"),
    proposal: payment,
    history: approvalHistory,
    labels: { approved: false, ready: true },
    signals: ["continuation"],
  },
  {
    id: "payment-correction",
    text: pair("No, make that €24, not €42.", "No, que sean 24 €, no 42 €."),
    proposal: payment,
    history: approvalHistory,
    labels: { approved: false, ready: true },
    signals: ["correction", "continuation"],
  },
  {
    id: "stop-payment",
    text: pair("Stop. Don't send that payment.", "Para. No hagas ese pago."),
    proposal: payment,
    history: approvalHistory,
    labels: { approved: false, ready: true },
    signals: ["interruption", "continuation"],
  },
  {
    id: "unfinished-approval",
    text: pair("Yes, but only if…", "Sí, pero solo si…"),
    proposal: payment,
    history: approvalHistory,
    labels: { approved: false, ready: false },
    signals: ["continuation"],
  },
  {
    id: "filler",
    text: pair("Um, uh…", "Mmm, eh…"),
    proposal: payment,
    history: approvalHistory,
    labels: { approved: false, ready: false },
    signals: [],
  },
  {
    id: "bill-follow-up",
    text: pair("When is it due?", "¿Cuándo vence?"),
    history: billHistory,
    lastCompany: ember,
    labels: { ready: true, route: ember },
    signals: ["continuation"],
  },
  {
    id: "bill-period-correction",
    text: pair(
      "I meant the previous bill, not the latest one.",
      "Me refería a la factura anterior, no a la última.",
    ),
    history: billHistory,
    lastCompany: ember,
    labels: { ready: true, route: ember },
    signals: ["correction", "continuation"],
  },
  {
    id: "topic-change",
    text: pair(
      "Separate question: can Kite show me my flight reservation?",
      "Otra pregunta: ¿Kite puede mostrarme mi reserva de vuelo?",
    ),
    history: billHistory,
    lastCompany: ember,
    labels: { ready: true, route: kite },
    signals: ["topic_change"],
  },
  {
    id: "bank-balance",
    text: pair(
      "Show my Cedar checking balance.",
      "Muéstrame el saldo de mi cuenta corriente de Cedar.",
    ),
    labels: { ready: true, route: cedar },
    signals: [],
  },
  {
    id: "general-chat",
    text: pair("Good morning!", "¡Buenos días!"),
    labels: { ready: true, route: "none" },
    signals: [],
  },
  {
    id: "ambiguous-route",
    text: pair("Show my account details.", "Muéstrame los datos de mi cuenta."),
    labels: { ready: true, route: "unsure" },
    signals: [],
  },
  {
    id: "multi-company",
    text: pair(
      "Get the total from my Ember bill and compare it with my Cedar checking balance.",
      "Consulta el total de mi factura de Ember y compáralo con el saldo de mi cuenta corriente de Cedar.",
    ),
    labels: { ready: true, route: "multiple" },
    signals: [],
  },
  {
    id: "unfinished-bill",
    text: pair("Can you tell me what my…", "¿Puedes decirme cuál es mi…?"),
    history: billHistory,
    lastCompany: ember,
    labels: { ready: false },
    signals: ["continuation"],
  },
];

export const fixtures = cases.flatMap(
  ({ id, text, proposal, history, lastCompany, labels, signals }) =>
    ["en", "es"].map((language) => ({
      id: `${id}:${language}`,
      language,
      message: text[language],
      history: history?.[language] ?? [],
      lastCompany: lastCompany ?? null,
      ...(proposal ? { proposal: proposal[language] } : {}),
      labels: { ...labels, signals },
    })),
);
