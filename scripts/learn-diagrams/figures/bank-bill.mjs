import {
  GREEN,
  INK_SOFT,
  TINT,
  arrow,
  centred,
  line,
  node,
  rect,
  svg,
  tag,
} from "../draw.mjs";

// One possible bank policy: the customer confirms in the bank’s own app.
function draw(variant) {
  const narrow = variant === "narrow";
  const width = narrow ? 360 : 720;
  const gap = narrow ? 12 : 32;
  const w = (width - gap) / 2 - 1;
  const size = narrow ? 14 : 15;
  const out = [];
  function label(cx, cy, words, style = {}) {
    out.push(
      ...centred(words, {
        cx,
        cy,
        size,
        lineHeight: 19,
        weight: 500,
        ...style,
      }),
    );
  }
  out.push(
    node({
      kind: "you",
      x: 1,
      y: 1,
      w: width - 2,
      h: 48,
      title: "“Pay my electricity bill from checking.”",
      size: size + 1,
    }),
    arrow({
      points: [
        [width / 2, 49],
        [width / 2, 77],
      ],
    }),
    rect({ x: 1, y: 77, w: width - 2, h: narrow ? 88 : 68 }),
  );
  label(width / 2, 100, ["Customer’s personal agent"], {
    size: size + 1,
    weight: 600,
  });
  label(
    width / 2,
    narrow ? 134 : 124,
    narrow
      ? [
          "Reads the bill, then requests payment",
          "using the amount and reference",
        ]
      : [
          "Reads the bill, then requests payment using the amount and reference",
        ],
    { fill: INK_SOFT },
  );

  const companies = [
    {
      grant: narrow ? ["Read bills"] : ["Permission to read bills"],
      name: ["Electric utility"],
      action: narrow
        ? ["Returns the bill", "and its reference"]
        : ["Returns the bill and its reference"],
      detail: ["Amount: $183.78"],
      result: narrow
        ? ["Permission to read", "a bill gives no", "access to funds."]
        : ["Permission to read a bill gives", "no access to funds."],
    },
    {
      grant: narrow ? ["Propose payments"] : ["Permission to propose payments"],
      name: narrow ? ["Bank", "(example policy)"] : ["Bank (example policy)"],
      action: narrow
        ? ["Checks the payee", "and amount"]
        : ["Checks the payee and amount"],
      detail: ["Payment: $183.78"],
      result: narrow
        ? ["Bank app approval", "The bank sends", "a receipt."]
        : [
            "Customer confirms in the bank’s app",
            "The bank pays and sends a receipt.",
          ],
    },
  ];
  const start = narrow ? 165 : 145;
  const top = start + 88;
  const end = narrow ? 505 : 404;
  companies.forEach((company, i) => {
    const x = 1 + i * (w + gap);
    const cx = x + w / 2;
    const divider = top + (narrow ? 152 : 92);
    out.push(
      line({
        x1: cx,
        x2: cx,
        y1: start,
        y2: start + 20,
        stroke: GREEN,
        sw: 1.5,
      }),
      arrow({
        points: [
          [cx, top - 20],
          [cx, top],
        ],
      }),
      rect({ x, y: top, w, h: end - top, fill: TINT }),
      line({ x1: x + 12, x2: x + w - 12, y1: divider, y2: divider }),
    );
    label(cx, start + 34, ["Poppy session"], { weight: 600, fill: GREEN });
    label(cx, start + 54, company.grant, { fill: GREEN });
    label(cx, top + (narrow ? 30 : 23), company.name, {
      weight: 600,
      size: size + 1,
    });
    label(cx, top + (narrow ? 75 : 49), company.action);
    label(cx, top + (narrow ? 119 : 71), company.detail, { fill: INK_SOFT });
    if (i === 0) {
      label(cx, (divider + end) / 2, company.result, { fill: INK_SOFT });
    } else {
      out.push(
        tag({
          x: cx,
          y: divider + (narrow ? 13 : 10),
          string: company.result[0],
          size,
        }).svg,
      );
      label(cx, end - (narrow ? 30 : 21), company.result.slice(1));
    }
  });
  return svg(width, end + 1, out);
}

export default {
  name: "bank-bill",
  alt: "A personal agent reads a $183.78 bill from an electric utility and uses the amount and reference to request payment in a separate session at the bank. Reading bills grants no access to funds. In this example the bank checks the payee and amount, the customer confirms in the bank’s app and the bank pays and sends a receipt.",
  caption:
    "In this example the customer starts with her agent and confirms the payment in the bank’s own app.",
  draw,
};
