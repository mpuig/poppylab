import {
  AMBER,
  GREEN,
  INK,
  INK_SOFT,
  PAPER,
  TINT,
  arrow,
  centred,
  line,
  rect,
  svg,
} from "./draw.mjs";

// A single customer request, two independent sessions and a result to report.
// Each label supplies its own line breaks for the narrow drawing.
export function twoCompanies(variant, { request, agent, companies, result }) {
  const narrow = variant === "narrow";
  const width = narrow ? 360 : 720;
  const middle = width / 2;
  const size = narrow ? 14 : 15;
  const out = [];
  function label(cx, cy, words, style = {}) {
    out.push(
      ...centred(narrow ? words : [words.join(" ")], {
        cx,
        cy,
        size,
        lineHeight: 19,
        weight: 500,
        ...style,
      }),
    );
  }
  function down(x, from, to, color = GREEN) {
    out.push(
      arrow({
        points: [
          [x, from],
          [x, to],
        ],
        color,
      }),
    );
  }

  const top = narrow ? 65 : 49;
  out.push(rect({ x: 1, y: 1, w: width - 2, h: top - 1, fill: INK }));
  label(middle, (top + 1) / 2, request, {
    size: size + 1,
    weight: 600,
    fill: PAPER,
  });
  down(middle, top, top + 24);
  const bottom = top + (narrow ? 112 : 92);
  out.push(rect({ x: 1, y: top + 24, w: width - 2, h: bottom - top - 24 }));
  label(middle, top + 46, ["Personal agent"], { size: size + 1, weight: 600 });
  label(middle, bottom - (narrow ? 33 : 22), agent, { fill: INK_SOFT });

  const gap = narrow ? 12 : 32;
  const w = (width - 2 - gap) / 2;
  const y = bottom + 64;
  const h = narrow ? 176 : 122;
  companies.forEach(
    (
      { name, details, outcome, channel = "Poppy session", direct = false },
      i,
    ) => {
      const x = 1 + i * (w + gap);
      const cx = x + w / 2;
      const tone = direct ? AMBER : GREEN;
      out.push(
        line({
          x1: cx,
          x2: cx,
          y1: bottom,
          y2: bottom + 16,
          stroke: tone,
          sw: 1.5,
        }),
      );
      label(cx, bottom + 31, [channel], { weight: 600, fill: tone });
      down(cx, bottom + 46, y, tone);
      out.push(rect({ x, y, w, h, fill: TINT, stroke: direct ? AMBER : INK }));
      label(cx, y + 23, [name], { size: size + 1, weight: 600 });
      label(cx, y + (narrow ? 72 : 52), details, { fill: INK_SOFT });
      const divider = y + (narrow ? 111 : 76);
      out.push(line({ x1: x + 12, x2: x + w - 12, y1: divider, y2: divider }));
      label(cx, (divider + y + h) / 2, outcome, { weight: 600 });
    },
  );
  const height = narrow ? 506 : 405;
  label(middle, (y + h + height) / 2, result, { weight: 600, size: size + 1 });
  return svg(width, height, out);
}
