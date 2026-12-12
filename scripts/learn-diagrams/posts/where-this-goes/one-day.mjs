import { MUTED, card, svg, tag, text } from "../../draw.mjs";

/**
 * Where this goes (the last post): one day of Elena's errands across the
 * lab's companies, each done by her agent, with what only she does (amber):
 * approving a payment and a refund. A standing instruction covers the one
 * change she doesn't approve herself.
 */

const ERRANDS = [
  {
    when: "Morning",
    title: "Fernwick Power & Light, then Harborline Bank",
    sub: "Iris reads last week's EV charger usage, from the meters she shared, and asks Harborline to pay October's bills with only the amount, the reference and the month",
    elena: "Elena approves Harborline's terms",
  },
  {
    when: "Lunch",
    title: "Lantern Noodle Bar",
    sub: "Iris moves her delivery to Sunday and adds a dessert: $37 becomes $43, within her $50 standing instruction, so Iris approves as her agent",
  },
  {
    when: "Earlier",
    title: "Lantern's Company Agent",
    sub: "Iris reports the missing pork gyoza, and Lantern proposes an $8 refund",
    elena: "Elena approves the refund",
  },
  {
    when: "Earlier",
    title: "Lantern Noodle Bar",
    sub: "Elena wants to pay with a gift card Lantern doesn't take through the protocol: Lantern answers with its phone number and keeps Iris's report",
  },
];
const NOTE = {
  kind: "frame",
  title: "Throughout",
  sub: "Iris holds no password, each company keeps its own brand and rules, and Elena can disconnect Iris from each company's account page.",
};

function errands({ x, w, labelW, gap, size, subSize, pad, tagSize }) {
  const out = [];
  let y = 1;
  for (const e of ERRANDS) {
    if (labelW)
      out.push(text(e.when, { x, y: y + 24, size, weight: 600, fill: MUTED }));
    else {
      out.push(
        text(e.when, { x, y: y + 14, size: subSize, weight: 600, fill: MUTED }),
      );
      y += 24;
    }
    const c = card({
      kind: "company",
      x: x + labelW,
      y,
      w: w - labelW,
      title: e.title,
      sub: e.sub,
      size,
      subSize,
      pad,
    });
    out.push(c.svg);
    y += c.h;
    if (e.elena) {
      y += 8;
      out.push(
        tag({
          x: x + labelW,
          y,
          string: e.elena,
          size: tagSize,
          anchor: "start",
        }).svg,
      );
      y += 28;
    }
    y += gap;
  }
  const n = card({
    ...NOTE,
    x: x + labelW,
    y,
    w: w - labelW,
    size,
    subSize,
    pad,
  });
  out.push(n.svg);
  return { out, bottom: y + n.h };
}

function wide() {
  const { out, bottom } = errands({
    x: 1,
    w: 718,
    labelW: 110,
    gap: 18,
    size: 15,
    subSize: 14,
    pad: 14,
    tagSize: 14,
  });
  return svg(720, bottom + 1, out);
}

function narrow() {
  const { out, bottom } = errands({
    x: 1,
    w: 358,
    labelW: 0,
    gap: 14,
    size: 14,
    subSize: 13,
    pad: 12,
    tagSize: 13,
  });
  return svg(360, bottom + 1, out);
}

export default {
  name: "one-day",
  alt: "One day of Elena's errands, each done by Iris, her agent. In the morning, Iris reads last week's EV charger usage at Fernwick Power & Light, from the meters she shared, and asks Harborline Bank to pay October's bills with only the amount, the reference and the month; Elena approves Harborline's terms. At lunch, Iris moves her Lantern Noodle Bar delivery to Sunday and adds a dessert: $37 becomes $43, within her $50 standing instruction, so Iris approves as her agent. Earlier, Iris reported missing pork gyoza to Lantern's Company Agent, which proposed an $8 refund that Elena approved; and Elena wanted to pay with a gift card Lantern doesn't take through the protocol, so Lantern answered with its phone number and kept the report. Throughout, Iris holds no password, each company keeps its own brand and rules, and Elena can disconnect Iris from each company's account page.",
  caption:
    "A day of small errands across five companies: the agent does the legwork, and Elena approves what moves money.",
  draw: (variant) => (variant === "wide" ? wide() : narrow()),
};
