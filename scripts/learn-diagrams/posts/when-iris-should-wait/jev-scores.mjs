import { GREEN, INK, TINT, rect, svg, text } from "../../draw.mjs";

const rows = [
  ["Yes, but before paying…", 0.12, 0.08],
  ["…how much will I have left in my account?", 0.91, 0.05],
  ["Yes, pay Fernwick $84 now.", 0.94, 0.97],
];

function draw(variant) {
  const width = variant === "wide" ? 720 : 360;
  const out = [];
  rows.forEach(([phrase, complete, approval], i) => {
    const y = 26 + i * 114;
    out.push(text(phrase, { x: 10, y, weight: 600 }));
    [complete, approval].forEach((score, j) => {
      const baseline = y + 29 + j * 26;
      const fill = j ? INK : GREEN;
      const bar = { x: 110, y: baseline - 11, h: 10, rx: 2, sw: 0 };
      const w = width - 168;
      out.push(
        text(j ? "Approved" : "Finished", { x: 10, y: baseline, fill }),
        rect({ ...bar, w, fill: TINT }),
        rect({ ...bar, w: w * score, fill }),
        text(score.toFixed(2), {
          x: width - 10,
          y: baseline,
          anchor: "end",
          fill,
        }),
      );
    });
  });
  return svg(width, 330, out);
}

export default {
  name: "jev-scores",
  alt: "Finishing the balance question raises the completion score from 0.12 to 0.91 while approval stays low. An explicit payment instruction scores 0.94 for completion and 0.97 for approval.",
  caption:
    "When I finish asking about my balance, I want an answer, not a payment.",
  draw,
};
