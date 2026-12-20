/**
 * Juniper Market: the first fictional PAP 1.0 example Company — a grocery
 * with a basket, recurring delivery, orders, simulated invoices, support
 * cases, a profile and a customer website. Runs on the portable gateway
 * (`@poppy-lab/pap-company`) in Node and in Cloudflare Workers.
 * Independent experiment, not affiliated with the protocol's authors.
 */
import {
  MCP_PATH,
  logoUri,
  mcpToolRowsHtml,
  type CompanyDefinition,
} from "@poppy-lab/pap-company";
import { logo } from "./logo.js";
import { accountPaths } from "./openapi.js";
import { servicePaths } from "./service-openapi.js";
import { operations, type Commerce } from "./operations.js";
import { loginLimit, website } from "./website.js";
import { browserSignInHint, browserSignInScope } from "@poppy-lab/pap-core";
import { consentExpiredPage, consentPage } from "./consent-page.js";
import { persona, personas } from "./personas.js";
import { forAgentsPage, homePage } from "./home.js";
import { howItWorksPage, type AgentGuide } from "./how-it-works.js";
import { juniperAgent, PHONE, PHONE_HOURS } from "./agent.js";
import { skills } from "./skills.js";

const products = [
  {
    id: "oranges",
    name: "Cara cara oranges",
    price: 450,
    unit: "bag",
    category: "fruit",
    stock: 24,
  },
  {
    id: "broccoli",
    name: "Purple sprouting broccoli",
    price: 325,
    unit: "bunch",
    category: "vegetables",
    stock: 18,
  },
  {
    id: "apples",
    name: "Pink lady apples",
    price: 390,
    unit: "bag",
    category: "fruit",
    stock: 32,
  },
  {
    id: "coffee",
    name: "Juniper house coffee",
    price: 1400,
    unit: "250g bag",
    category: "pantry",
    stock: 12,
  },
  {
    id: "sourdough",
    name: "Country sourdough loaf",
    price: 550,
    unit: "loaf",
    category: "bakery",
    stock: 16,
  },
  {
    id: "oat_milk",
    name: "Barista oat milk",
    price: 380,
    unit: "1L carton",
    category: "dairy",
    stock: 28,
  },
  {
    id: "eggs",
    name: "Free-range eggs",
    price: 620,
    unit: "dozen",
    category: "dairy",
    stock: 20,
  },
  {
    id: "tomatoes",
    name: "Vine-ripened tomatoes",
    price: 410,
    unit: "500g punnet",
    category: "vegetables",
    stock: 25,
  },
  {
    id: "avocados",
    name: "Hass avocados",
    price: 525,
    unit: "pack of 3",
    category: "fruit",
    stock: 19,
  },
  {
    id: "olive_oil",
    name: "Cold-pressed extra virgin olive oil",
    price: 1250,
    unit: "500ml bottle",
    category: "pantry",
    stock: 15,
  },
  {
    id: "pasta",
    name: "Bronze-die rigatoni",
    price: 340,
    unit: "500g pack",
    category: "pantry",
    stock: 40,
  },
  {
    id: "cheddar",
    name: "Aged farmhouse cheddar",
    price: 690,
    unit: "250g block",
    category: "dairy",
    stock: 14,
  },
];
const paths = {
  ...accountPaths,
  ...servicePaths,
  "/api/products": {
    get: {
      operationId: "list_products",
      summary:
        "Browse products, prices in cents, current stock, and a photo URL (image) for each",
      responses: { "200": { description: "Product catalogue" } },
    },
  },
  "/api/delivery": {
    get: {
      operationId: "delivery_info",
      summary: "Get delivery days, charges, and coverage",
      responses: { "200": { description: "Delivery information" } },
    },
  },
  "/api/policies": {
    get: {
      operationId: "store_policies",
      summary: "Get opening hours and returns policy",
      responses: { "200": { description: "Store policies" } },
    },
  },
};
/** The API's entry in `apis`; a reference to it repeats this URL (§9.2). */
const openapiUrl = (publicOrigin: string) => `${publicOrigin}/openapi.json`;
/** The operation that proposes a support case, for the customer to approve. */
const SUPPORT_CASE_OPERATION =
  servicePaths["/api/account/case-proposal"].post.operationId;

const delivery = {
  days: ["Tuesday", "Thursday", "Saturday"],
  fee_cents: 500,
  free_above_cents: 3500,
  currency: "USD",
  coverage: "Within 5 miles of Juniper Market",
  note: "Fictional demo; no real deliveries.",
};
const policies = {
  hours: "Monday–Saturday, 8am–7pm; Sunday, 9am–4pm",
  returns:
    "Fresh produce issues can be reported within 48 hours for a replacement or refund.",
};

type State = { commerce?: Commerce };

export function juniperCompany(options: {
  portal: boolean;
  /** On Workers, where only Cloudflare sets `CF-Connecting-IP`. */
  workers?: boolean;
}): CompanyDefinition<State> {
  // Outside `mount`, which runs once for each visitor's copy.
  const logins = loginLimit(
    options.workers ? (c) => c.req.header("cf-connecting-ip") ?? "" : undefined,
  );
  /** What "How it works" shows, read from this definition and the seed data. */
  const guide = (publicOrigin: string): AgentGuide => {
    const elena = personas[0]!;
    return {
      discovery: company.discovery(publicOrigin, new URL(publicOrigin).host),
      paths: paths as unknown as AgentGuide["paths"],
      excluded: (company.excludedTasks?.(publicOrigin) ?? []).map((task) =>
        String(task.task),
      ),
      phone: PHONE,
      example: {
        ask: "Move my recurring delivery to Saturday.",
        delivery: "delivery_001",
        customer: elena.name,
        fromDay: elena.day,
        toDay: "Saturday",
        items: Object.entries(elena.items).map(([id, quantity]) => {
          const product = products.find((p) => p.id === id)!;
          return {
            name: product.name,
            quantity,
            cents: product.price * quantity,
          };
        }),
      },
    };
  };
  const company = {
    name: "Juniper Market",
    readScope: "poppy:read",
    writeScope: "poppy:write",
    consent: ({
      nonce,
      passwordRequired,
      scopes,
      client,
      clientHost,
      account,
    }) =>
      consentPage(nonce, passwordRequired, scopes, client, clientHost, account),
    consentExpired: consentExpiredPage,
    persona,
    defaultAccount: "elena",
    paths,
    agent: {
      name: "Juniper's automated agent",
      handoff: {
        text: `Nobody at Juniper can join this conversation right now. Call ${PHONE} (${PHONE_HOURS}).`,
        data: { handoff: "unavailable", phone: PHONE, hours: PHONE_HOURS },
      },
    },
    logo,
    discovery: (publicOrigin, publicDomain) => {
      return {
        protocol_version: "1.0",
        organization: {
          name: "Juniper Market",
          domain: publicDomain,
          logo_uri: logoUri(publicOrigin),
        },
        auth: {
          issuer: publicOrigin,
          // Juniper's own scope names; PAP 1.0 defines only poppy:browser-sign-in.
          scopes: {
            "poppy:read":
              "See your basket, orders, recurring delivery, profile, simulated invoices and support cases.",
            "poppy:write":
              "Propose basket, checkout, delivery, profile and support-case changes. You approve each one separately.",
            ...browserSignInScope("Juniper"),
          },
          scope_hints: {
            "poppy:read": { changes: "none", personal_data: true },
            // Checkout places a (fictional) order, which can't be undone.
            "poppy:write": { changes: "irreversible", personal_data: true },
            ...browserSignInHint,
          },
        },
        extensions: { operations: [{ version: "3" }] },
        agent: {
          protocols: [
            {
              type: "poppy",
              endpoint: `${publicOrigin}/poppy/conversations`,
              description:
                'Juniper\'s automated agent: store hours and policies, the status of your deliveries, and reporting a problem with an order, which opens a support case. It answers structured requests; send {"request":"help"} for the list.',
            },
          ],
        },
        apis: [
          {
            type: "openapi",
            url: openapiUrl(publicOrigin),
            description:
              "Products, delivery information, opening hours, and returns policies",
          },
          {
            type: "mcp",
            url: `${publicOrigin}${MCP_PATH}`,
            description:
              "The same operations as MCP tools: products, delivery and policies, and your basket, orders, recurring delivery, profile and support cases",
          },
        ],
        web: {
          browser_session_endpoint: `${publicOrigin}/poppy/browser-session`,
        },
        tasks: { endpoint: `${publicOrigin}/poppy/tasks` },
      };
    },
    excludedTasks: (publicOrigin) => {
      return [
        {
          task: "Get a refund",
          alternative: {
            instructions:
              "Refunds are reviewed by a person. Open a support case on the website, or ask the agent to open one for the order.",
            references: [{ type: "web", url: `${publicOrigin}/help` }],
          },
        },
        {
          task: "Cancel a placed order",
          alternative: {
            instructions:
              "Placed orders can't be cancelled. The recurring delivery can be moved or changed instead.",
          },
        },
        { task: "Delete my account" },
      ];
    },
    // §9.4: how to move the recurring delivery and open a support case.
    skills,
    // §9.3: Juniper's own matching, no model. A report it has no particular
    // answer for is still something its staff can take up, so every report
    // gets an alternative and none a plain 202.
    feedback: ({ task, description }, publicOrigin) => {
      const said = `${task} ${description}`.toLowerCase();
      if (/gift ?card|voucher|business account|bulk|invoice address/.test(said))
        return {
          instructions: `Gift cards, business accounts and bulk orders are handled by customer service at ${PHONE} (fictional number). The help page lists the frequent questions.`,
          references: [{ type: "web", url: `${publicOrigin}/help` }],
        };
      return {
        instructions:
          "What Juniper's API, agent and website can't do can be asked of its staff in a support case. Opening one needs the customer signed in with the permission to propose changes (poppy:write), and the customer approves the case's exact words before it is created. A person reviews the case; in this demo the first reply is an automatic test reply.",
        references: [
          {
            type: "openapi",
            url: openapiUrl(publicOrigin),
            operation_id: SUPPORT_CASE_OPERATION,
          },
        ],
      };
    },
    // The home page shows product photos from its own origin, nothing else.
    pageHeaders: {
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    },
    landing: (publicOrigin) =>
      homePage(publicOrigin, { products, delivery, policies }),
    pages: {
      "/for-agents": (publicOrigin): string =>
        forAgentsPage(publicOrigin, mcpToolRowsHtml(company)),
      "/how-it-works": (publicOrigin) =>
        howItWorksPage(publicOrigin, guide(publicOrigin)),
    },
    mount(app, ctx) {
      ctx.state.commerce ??= { customers: {}, records: {} };
      const commerce = operations(
        app,
        ctx.sessionFor,
        ctx.state.commerce,
        ctx.gate,
        ctx.activity,
      );
      website(
        app,
        ctx,
        commerce.view,
        commerce.services,
        options.portal,
        logins,
      );
      app.get("/api/products", (c) =>
        c.json({
          currency: "USD",
          products: products.map((p) => ({
            ...p,
            image: `${ctx.origin}/img/${p.id}.webp`,
          })),
        }),
      );
      app.get("/api/delivery", (c) => c.json(delivery));
      app.get("/api/policies", (c) =>
        c.json({
          ...policies,
          note: "Fictional demo; no real purchases or refunds.",
        }),
      );
      ctx.converse(juniperAgent(commerce, { ...policies, delivery }));
    },
  } satisfies CompanyDefinition<State>;
  return company;
}
