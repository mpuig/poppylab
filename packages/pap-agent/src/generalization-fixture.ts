// Invented participants; no sector classification runs in the replay.
const examples = [
  [
    "Orvessa",
    "insurance",
    "claim",
    "Check the inspection date for my storm claim.",
    "en",
  ],
  [
    "Nivulo",
    "healthcare",
    "referral",
    "¿En qué estado está mi derivación?",
    "es",
  ],
  ["Tembric", "logistics", "parcel", "我退回的包裹到哪儿了？", "zh"],
  ["Veldora", "retail", "refund", "返品の返金状況を確認してください。", "ja"],
  ["Sarnivel", "banking", "deposit", "هل وصل الإيداع إلى حسابي؟", "ar"],
  [
    "Edravin",
    "utilities",
    "meter",
    "मेरी पिछली मीटर रीडिंग की तारीख बताइए।",
    "hi",
  ],
  [
    "Lomvexa",
    "education",
    "enrollment",
    "A minha matrícula já foi confirmada?",
    "pt",
  ],
  [
    "Uldaren",
    "government",
    "permit",
    "На какой стадии моё заявление на разрешение?",
    "ru",
  ],
  [
    "Bravulen",
    "hospitality",
    "reservation",
    "Können Sie meine späteste Ankunftszeit nachsehen?",
    "de",
  ],
  [
    "Kestriva",
    "airline",
    "seat",
    "Vérifiez si ma place côté hublot est confirmée.",
    "fr",
  ],
  ["Zovelle", "telecom", "usage", "이번 달에 데이터가 얼마나 남았나요?", "ko"],
] as const;

export const services = examples.map(
  ([name, sector, record, message, language]) => ({
    name,
    sector,
    record,
    message,
    language,
    origin: `https://${name.toLowerCase()}.invalid`,
    tool: `read_${record}`,
    path: `/api/${record}`,
  }),
);
export type Service = (typeof services)[number];

export const groups = [
  services.slice(0, 3),
  services.slice(3, 6),
  services.slice(6, 9),
  services.slice(9),
];
export const proposal = {
  operation: "request_inspection",
  path: "/api/inspection",
  schema: {
    type: "object",
    properties: { note: { type: "string" } },
    required: ["note"],
    additionalProperties: false,
  },
  draft: "Prépare une demande d’inspection, sans la transmettre.",
  confirm: "Transmets la demande affichée.",
  payload: { note: "synthetic-draft-canary" },
};

export const readCanary = (service: Service) =>
  `synthetic-${service.record}-canary`;
