import {
  GREEN,
  GREEN_WASH,
  INK,
  INK_SOFT,
  PAPER,
  TINT,
  arrow,
  centred,
  line,
  node,
  rect,
  svg,
} from "../draw.mjs";

// Reference enterprise architecture: own channels stay direct; external personal
// agents enter through Poppy into chosen interfaces above shared controls and
// deterministic business systems.
function draw(variant) {
  const narrow = variant === "narrow";
  const width = narrow ? 360 : 720;
  const gap = narrow ? 12 : 32;
  const w = (width - gap) / 2 - 1;
  const size = narrow ? 13 : 15;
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

  // Top: customer
  out.push(
    node({
      kind: "you",
      x: 1,
      y: 1,
      w: width - 2,
      h: 42,
      title: "Customer",
      size: narrow ? 15 : 17,
    }),
  );

  const routes = [
    {
      fill: TINT,
      stroke: INK,
      title: narrow
        ? ["Company’s own", "channels"]
        : ["Company’s own channels"],
      examples: narrow
        ? ["App, web, phone", "or own assistant"]
        : ["App, web, phone or own assistant"],
      exchange: narrow ? ["Direct", "integration"] : ["Direct integration"],
      ifaceFill: TINT,
      ifaceStroke: INK,
      ifaceTitle: ["Private APIs"],
      ifaceSub: narrow
        ? ["Existing internal", "interfaces"]
        : ["Existing internal interfaces"],
    },
    {
      fill: PAPER,
      stroke: INK,
      title: narrow
        ? ["Customer’s", "personal agent"]
        : ["Customer’s personal agent"],
      examples: narrow
        ? ["Chosen by", "the customer"]
        : ["Chosen by the customer"],
      exchange: narrow
        ? ["Poppy", "Discovery, identity,", "sessions & OAuth"]
        : ["Poppy", "Discovery, identity, sessions & OAuth"],
      ifaceFill: GREEN_WASH,
      ifaceStroke: GREEN,
      ifaceTitle: narrow
        ? ["Published", "interfaces"]
        : ["Published agent interfaces"],
      ifaceSub: narrow
        ? ["API, MCP, chat", "or browser join"]
        : ["API, MCP, chat or browser join"],
    },
  ];

  const chanY = 66;
  const chanH = narrow ? 88 : 58;
  const ifaceY = narrow ? 250 : 204;
  const ifaceH = narrow ? 86 : 58;
  const controlsY = ifaceY + ifaceH + 24;
  const end = narrow ? 514 : 404;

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
    down(43, chanY);
    out.push(
      rect({
        x,
        y: chanY,
        w,
        h: chanH,
        fill: route.fill,
        stroke: route.stroke,
      }),
    );
    label(cx, chanY + (narrow ? 25 : 20), route.title, {
      weight: 600,
      size: size + 1,
    });
    label(cx, chanY + (narrow ? 63 : 41), route.examples, { fill: INK_SOFT });

    const mid = (chanY + chanH + ifaceY) / 2;
    const half = route.exchange.length * 9 + 4;
    out.push(
      line({
        x1: cx,
        x2: cx,
        y1: chanY + chanH,
        y2: mid - half,
        stroke: color,
        sw: 1.5,
      }),
    );
    label(cx, mid, route.exchange, { fill: color, weight: 600 });
    down(mid + half, ifaceY);

    out.push(
      rect({
        x,
        y: ifaceY,
        w,
        h: ifaceH,
        fill: route.ifaceFill,
        stroke: route.ifaceStroke,
      }),
    );
    label(cx, ifaceY + (narrow ? 25 : 20), route.ifaceTitle, {
      weight: 600,
      size: size + 1,
      fill: i === 1 ? GREEN : INK,
    });
    label(cx, ifaceY + (narrow ? 62 : 41), route.ifaceSub, { fill: INK_SOFT });
    down(ifaceY + ifaceH, controlsY);
  });

  // Shared controls + existing core systems
  out.push(
    rect({ x: 1, y: controlsY, w: width - 2, h: end - controlsY, fill: TINT }),
  );
  label(width / 2, controlsY + 19, ["Shared company controls"], {
    weight: 600,
    size: size + 1,
  });
  label(
    width / 2,
    controlsY + (narrow ? 49 : 40),
    narrow
      ? ["Customer sign-in, permissions,", "approvals, risk rules and audit"]
      : ["Customer sign-in, permissions, approvals, risk rules and audit"],
    { fill: INK_SOFT },
  );

  const divider = controlsY + (narrow ? 78 : 58);
  out.push(line({ x1: 17, x2: width - 17, y1: divider, y2: divider }));
  label(
    width / 2,
    divider + 19,
    narrow
      ? ["Existing business systems"]
      : ["Existing business systems (no AI required)"],
    { weight: 600, size: size + 1 },
  );
  label(
    width / 2,
    divider + (narrow ? 49 : 40),
    narrow
      ? [
          "Bookings, orders, billing, accounts,",
          "CRM and staff tools (no AI required)",
        ]
      : ["Bookings, orders, billing, accounts, CRM and staff tools"],
    { fill: INK_SOFT },
  );

  return svg(width, end + 1, out);
}

export default {
  name: "company-architecture",
  alt: "A customer reaches a company through two routes. The company’s own channels (app, web, phone or own assistant) connect directly to private APIs. A customer’s personal agent uses Poppy for discovery, agent identity, sessions and OAuth to reach published agent interfaces: API, MCP, chat or browser join. Both routes pass through shared company controls (customer sign-in, permissions, approvals, risk rules and audit) above existing deterministic business systems such as bookings, orders, billing, accounts, CRM and staff tools.",
  caption:
    "Own channels stay on private APIs; personal agents enter through Poppy above the same controls and business systems.",
  draw,
};
