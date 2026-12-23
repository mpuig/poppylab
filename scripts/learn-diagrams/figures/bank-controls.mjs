import { GREEN, INK, INK_SOFT, line, lines, svg, text } from "../draw.mjs";

// Each row separates what travels over the protocol from a bank decision.
const controls = [
  [
    "Which agent is calling?",
    "Signed session header",
    "Verify the caller and decide",
    "which agents to accept.",
  ],
  [
    "Whose account is it?",
    "Account access via OAuth",
    "Authenticate the customer",
    "and check account access.",
  ],
  [
    "What may the agent do?",
    "Permissions for each action",
    "Separate reading an account",
    "from proposing a payment.",
  ],
  [
    "Who approved the terms?",
    "Approver and terms revision",
    "Decide when the customer",
    "must confirm in the bank’s app.",
  ],
  [
    "May the payment proceed?",
    "Payment request",
    "Apply fraud checks and limits.",
    "Execute or refuse the payment.",
  ],
  [
    "What happened?",
    "Request IDs and responses",
    "Keep the financial records",
    "and evidence for audit.",
  ],
];

function draw(variant) {
  const narrow = variant === "narrow";
  const width = narrow ? 360 : 720;
  const rowHeight = narrow ? 116 : 60;
  const out = [];
  const heading = { y: 26, size: 16, weight: 600 };
  if (!narrow) {
    out.push(
      text("Payment controls", { ...heading, x: 4 }),
      text("What Poppy can carry", { ...heading, x: 229, fill: GREEN }),
      text("What the bank does", { ...heading, x: 476 }),
    );
  }
  const top = narrow ? 1 : 43;
  controls.forEach(([question, evidence, first, second], index) => {
    const y = top + index * rowHeight;
    out.push(
      line({
        x1: 0,
        x2: width,
        y1: y,
        y2: y,
        stroke: index === 0 ? INK : undefined,
      }),
      text(question, {
        x: 4,
        y: y + (narrow ? 24 : 35),
        size: 15,
        weight: 600,
      }),
      text(narrow ? `Poppy: ${evidence}` : evidence, {
        x: narrow ? 4 : 229,
        y: y + (narrow ? 47 : 35),
        fill: GREEN,
        weight: 500,
      }),
      ...lines([narrow ? `Bank: ${first}` : first, second], {
        x: narrow ? 4 : 476,
        y: y + (narrow ? 73 : 25),
        fill: INK_SOFT,
      }),
    );
  });
  return svg(width, narrow ? top + rowHeight * controls.length : 405, out);
}

export default {
  name: "bank-controls",
  alt: "Six bank controls. A signed session identifies the agent; the bank decides whether to accept it. The bank authenticates the customer for OAuth access and enforces separate permissions for reading and proposing payments. Operations can carry an approval for specific terms; the bank decides when to require its own confirmation. The bank checks risk and limits before execution and keeps audit evidence alongside request IDs and responses.",
  caption:
    "The bank decides whether to execute a payment even when the agent supplies a valid approval.",
  draw,
};
