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
} from "../draw.mjs";

// Poppy labels the exchange, not another server in front of the bank.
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
        lineHeight: 18,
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
      h: 44,
      title: "“Move $1,000 from checking to savings.”",
      size: narrow ? 15 : 17,
    }),
  );

  const routes = [
    {
      fill: TINT,
      title: narrow ? ["Bank’s own", "channels"] : ["Bank’s own channels"],
      examples: narrow
        ? ["App, web or", "in-app assistant"]
        : ["App, web or in-app assistant"],
      exchange: narrow ? ["Existing", "integration"] : ["Existing integration"],
      access: ["Bank’s private API"],
      options: narrow
        ? ["For the bank’s", "own software"]
        : ["For the bank’s own software"],
    },
    {
      title: narrow
        ? ["Customer’s", "personal agent"]
        : ["Customer’s personal agent"],
      examples: ["Text or voice"],
      exchange: narrow
        ? ["Poppy", "Discovery, sessions", "and sign-in"]
        : ["Poppy", "Discovery, sessions and sign-in"],
      access: narrow
        ? ["Interfaces the", "bank offers agents"]
        : ["Interfaces the bank offers agents"],
      options: narrow
        ? ["API, MCP server,", "chat or website"]
        : ["API, MCP server, chat or website"],
    },
  ];
  const entryY = narrow ? 305 : 209;
  const entryH = narrow ? 104 : 60;
  const checksY = entryY + entryH + 24;
  const end = narrow ? 589 : 404;
  routes.forEach((route, i) => {
    const x = 1 + i * (w + gap);
    const cx = x + w / 2;
    const color = i === 0 ? INK_SOFT : GREEN;
    const down = (from, to) =>
      out.push(
        arrow({
          points: [
            [cx, from],
            [cx, to],
          ],
          color,
        }),
      );
    down(45, 69);
    const h = narrow ? 104 : 60;
    out.push(rect({ x, y: 69, w, h, fill: route.fill }));
    label(cx, narrow ? 99 : 89, route.title, { weight: 600, size: size + 1 });
    label(cx, narrow ? 143 : 110, route.examples, { fill: INK_SOFT });
    const mid = (69 + h + entryY) / 2;
    const space = route.exchange.length * 9 + 4;
    out.push(
      line({
        x1: cx,
        x2: cx,
        y1: 69 + h,
        y2: mid - space,
        stroke: color,
        sw: 1.5,
      }),
    );
    label(cx, mid, route.exchange, { fill: color, weight: 600 });
    down(mid + space, entryY);
    out.push(rect({ x, y: entryY, w, h: entryH, fill: TINT }));
    label(cx, entryY + (narrow ? 30 : 20), route.access, { weight: 600 });
    label(cx, entryY + (narrow ? 74 : 41), route.options, { fill: INK_SOFT });
    down(entryY + entryH, checksY);
  });
  out.push(
    rect({ x: 1, y: checksY, w: width - 2, h: end - checksY, fill: TINT }),
  );
  label(width / 2, checksY + 18, ["Bank controls on both routes"], {
    weight: 600,
    size: size + 1,
  });
  label(
    width / 2,
    checksY + (narrow ? 48 : 39),
    narrow
      ? ["Identity, permissions, approvals,", "fraud checks, limits and audit"]
      : ["Identity, permissions, approvals, fraud checks, limits and audit"],
    { fill: INK_SOFT },
  );
  const divider = checksY + (narrow ? 78 : 56);
  out.push(line({ x1: 17, x2: width - 17, y1: divider, y2: divider }));
  label(width / 2, divider + 18, ["Bank services"], {
    weight: 600,
    size: size + 1,
  });
  label(
    width / 2,
    divider + (narrow ? 48 : 39),
    narrow
      ? ["Accounts, payments, cards,", "loans, mortgages and support"]
      : ["Accounts, payments, cards, loans, mortgages and support"],
    { fill: INK_SOFT },
  );
  return svg(width, end + 1, out);
}

export default {
  name: "bank-access",
  alt: "A customer asks to transfer $1,000. The bank’s own channels use its private API. A personal agent uses Poppy to discover the interfaces the bank offers, establish a signed session and request account access. The bank can offer an API, MCP server, chat or website. Its controls apply to both routes, across accounts, payments, cards, loans, mortgages and support.",
  caption:
    "The bank can offer the same transfer through its app and a customer’s agent without giving the agent access to its private API.",
  draw,
};
