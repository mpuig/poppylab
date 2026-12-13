export type FaqItem = {
  id: string;
  topic: string;
  question: string;
  answer: string;
  keywords: readonly string[];
};

export const FERNWICK_FAQS: readonly FaqItem[] = [
  {
    id: "kwh-definition",
    topic: "billing",
    question: "What is a kWh and how is my electricity bill calculated?",
    answer:
      "A kilowatt-hour (kWh) measures the electricity you use over time — equivalent to running a 1,000-watt appliance for one hour. Your monthly bill multiplies your kWh delivered in each rate band (flat or time-of-use) by the rate per kWh, minus any solar export credit.",
    keywords: ["kwh", "kilowatt", "bill", "calculate", "charges", "factura"],
  },
  {
    id: "digital-meter-reading",
    topic: "meters",
    question: "How do I read my digital electricity meter?",
    answer:
      "Read the numbers on the main display from left to right like an odometer, including any leading zeros. Record the whole-number digits and ignore decimals or red digits unless requested. You can submit a self-reported reading through your signed-in account.",
    keywords: [
      "meter",
      "reading",
      "digital",
      "odometer",
      "contador",
      "lectura",
    ],
  },
  {
    id: "why-bill-higher",
    topic: "billing",
    question: "Why is my electricity bill higher this month?",
    answer:
      "Monthly bills usually rise due to seasonal heating or air conditioning, EV charging during peak hours on a time-of-use plan, more days in the billing cycle, or a recent rate plan change. Sign in so your agent can compare your last two closed bills side by side.",
    keywords: [
      "higher",
      "expensive",
      "bill",
      "spike",
      "compare",
      "subido",
      "alta",
    ],
  },
  {
    id: "rate-plans",
    topic: "plans",
    question: "What is the difference between Flat Rate and Time-of-Use plans?",
    answer:
      "Flat Rate charges one steady price per kWh at any hour of the day. Time-of-Use charges less during off-peak overnight and midday hours and more during evening peak hours — ideal if you shift EV charging or laundry off-peak.",
    keywords: [
      "plan",
      "flat",
      "time-of-use",
      "tou",
      "peak",
      "off-peak",
      "tarifa",
    ],
  },
  {
    id: "move-service",
    topic: "service",
    question: "How do I start, stop, or transfer service when moving?",
    answer:
      "Open a service transfer support case with your move date and address at least 3 business days ahead. A final meter reading closes your old address and starts billing at the new location.",
    keywords: [
      "move",
      "start",
      "stop",
      "transfer",
      "address",
      "mudanza",
      "alta",
    ],
  },
  {
    id: "payment-autopay",
    topic: "billing",
    question: "When are bills due and how does autopay work?",
    answer:
      "Bills close on the 1st of each month and are due on the 21st. Each bill includes a payment reference for bank transfers, or you can enable simulated autopay with an optional high-bill alert threshold.",
    keywords: [
      "due",
      "autopay",
      "pay",
      "payment",
      "reference",
      "domiciliacion",
    ],
  },
  {
    id: "outage-safety",
    topic: "safety",
    question: "What should I do during a power outage or electrical hazard?",
    answer:
      "If you see a downed power line, sparks, or smell burning, stay far away and call emergency services immediately. Outage and safety reports are excluded from automated agent tools and must be reported directly via Fernwick's emergency line.",
    keywords: [
      "outage",
      "blackout",
      "sparks",
      "line",
      "danger",
      "emergency",
      "apagon",
      "corte",
    ],
  },
];

export function searchFaqs(query?: string): readonly FaqItem[] {
  const q = query?.trim().toLowerCase();
  if (!q) return FERNWICK_FAQS;
  const terms = q.split(/\s+/).filter(Boolean);
  const scored = FERNWICK_FAQS.map((item) => {
    const haystack =
      `${item.topic} ${item.question} ${item.answer} ${item.keywords.join(" ")}`.toLowerCase();
    const hits = terms.filter((t) => haystack.includes(t)).length;
    return { item, hits };
  })
    .filter((x) => x.hits > 0)
    .sort((a, b) => b.hits - a.hits);
  return scored.map((x) => x.item);
}
