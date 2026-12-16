import { it, expect, vi } from "vitest";
import { openApiTools } from "./openapi.ts";
const base = "https://company.example";
const options = (allowProposals = false) => ({
  allowProposals,
  blockedPaths: ["/control"],
  trace: vi.fn(),
  request: vi.fn(async () => ({ ok: true })),
});
const proposal = {
  operationId: "propose",
  summary: "Propose",
  "x-poppy-proposal": true,
  responses: { "202": { description: "Proposal" } },
  requestBody: {
    content: {
      "application/json": {
        schema: {
          type: "object",
          properties: {
            quantity: { type: "integer", minimum: 0, maximum: 10 },
          },
          required: ["quantity"],
          additionalProperties: false,
        },
      },
    },
  },
};
it("generates path/query tools with encoded arguments and runtime validation", async () => {
  const o = options();
  const tools = openApiTools(
    {
      paths: {
        "/orders/{id}": {
          get: {
            operationId: "order",
            parameters: [
              { name: "id", in: "path", schema: { type: "string" } },
              { name: "search", in: "query", schema: { type: "string" } },
            ],
          },
        },
      },
    },
    base + "/openapi.json",
    o,
  );
  await tools.order!.execute({ id: "ord_1", search: "a&b" });
  expect(o.request).toHaveBeenCalledWith(
    base + "/orders/ord_1?search=a%26b",
    "GET",
    undefined,
    [],
  );
  for (const input of [
    {},
    { id: ".." },
    { id: "a/b" },
    { id: "%2f" },
    { id: "a", extra: "x" },
  ])
    await expect(tools.order!.execute(input)).rejects.toThrow();
});
it.each([false, true])(
  "traces the OpenAPI target pathname, with deferred dispatch: %s",
  async (deferRequestTrace) => {
    const o = options();
    const tools = openApiTools(
      {
        servers: [{ url: "/api" }],
        paths: {
          "/statements/{id}": {
            get: {
              operationId: "statement",
              parameters: [
                { name: "id", in: "path", schema: { type: "string" } },
                { name: "cursor", in: "query", schema: { type: "string" } },
              ],
            },
          },
        },
      },
      base + "/openapi.json",
      { ...o, deferRequestTrace },
    );
    await tools.statement!.execute({ id: "café", cursor: "fictional" });
    const path = "/api/statements/caf%C3%A9";
    const text = `GET ${path} · Poppy Session`;
    expect(o.request).toHaveBeenCalledWith(
      `${base}${path}?cursor=fictional`,
      "GET",
      undefined,
      [],
      ...(deferRequestTrace ? [{ text, path }] : []),
    );
    expect(o.trace.mock.calls).toEqual(deferRequestTrace ? [] : [[text]]);
  },
);

it("never grants POST authority merely because metadata says proposal", () => {
  const o = options();
  expect(
    Object.keys(
      openApiTools(
        { paths: { "/change": { post: proposal } } },
        base + "/openapi.json",
        o,
      ),
    ),
  ).toEqual([]);
  expect(o.request).not.toHaveBeenCalled();
});
it("generates proposal body schemas and rejects invalid or extra fields before network", async () => {
  const o = options(true),
    tools = openApiTools(
      { paths: { "/change": { post: proposal } } },
      base + "/openapi.json",
      o,
    );
  await tools.propose!.execute({ quantity: 0 });
  expect(o.request).toHaveBeenCalledWith(
    base + "/change",
    "POST",
    { quantity: 0 },
    [],
  );
  for (const input of [
    { quantity: -1 },
    { quantity: 1.5 },
    { quantity: 100 },
    { quantity: 1, approved_by: "user" },
    {},
  ])
    await expect(tools.propose!.execute(input)).rejects.toThrow();
  expect(o.request).toHaveBeenCalledTimes(1);
});
it("asks the model what the user wants changed before a change to every occurrence, and sends nothing when it is one", async () => {
  const o = options(true),
    tools = openApiTools(
      {
        paths: {
          "/change": {
            post: { ...proposal, "x-poppy-change-scope": "recurring" },
          },
        },
      },
      base + "/openapi.json",
      o,
    );
  const tool = tools.propose!;
  // The tool says what it changes, and asks what the user asked for.
  expect(tool.description).toMatch(/every occurrence/);
  expect(tool.schema).toMatchObject({
    properties: {
      user_asked_for: { enum: ["every_occurrence", "one_occurrence"] },
    },
    required: expect.arrayContaining(["quantity", "user_asked_for"]),
  });
  // One occurrence: nothing sent, and the model is told why.
  expect(
    await tool.execute({ quantity: 2, user_asked_for: "one_occurrence" }),
  ).toMatchObject({ status: "not_sent", reason: "broader_than_asked" });
  expect(o.request).not.toHaveBeenCalled();
  // Every occurrence: sent, without the agent's own field.
  await tool.execute({ quantity: 2, user_asked_for: "every_occurrence" });
  expect(o.request).toHaveBeenCalledWith(
    base + "/change",
    "POST",
    { quantity: 2 },
    [],
  );
  await expect(tool.execute({ quantity: 2 })).rejects.toThrow();
});

/** An order change whose added dishes may come in packs (`x-poppy-pack`). */
const packed = (
  pack: unknown = {
    by: "dish_id",
    sizes: { "pork-gyoza": 6 },
    unit: "piece",
  },
) => ({
  paths: {
    "/change": {
      post: {
        ...proposal,
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  slot_id: { type: "string", enum: ["sat-1230", "sun-1300"] },
                  add: {
                    type: "array",
                    maxItems: 6,
                    items: {
                      type: "object",
                      properties: {
                        dish_id: {
                          type: "string",
                          enum: ["pork-gyoza", "edamame"],
                        },
                        quantity: {
                          type: "integer",
                          minimum: 1,
                          maximum: 5,
                          "x-poppy-pack": pack,
                        },
                      },
                      required: ["dish_id", "quantity"],
                      additionalProperties: false,
                    },
                  },
                },
                additionalProperties: false,
              },
            },
          },
        },
      },
    },
  },
});
it("asks the model how the user counted an item sold in packs, and sends nothing for a count that is unclear", async () => {
  const o = options(true),
    tool = openApiTools(packed(), base + "/openapi.json", o).propose!;
  // The tool says which items come in packs, and asks what was counted.
  expect(tool.description).toMatch(/pork-gyoza.*6/);
  expect(tool.schema).toMatchObject({
    properties: {
      user_counted: { enum: ["packs", "pieces", "unclear"] },
    },
    required: expect.arrayContaining(["user_counted"]),
  });
  // The annotation is the lab's own: the model never sees it.
  expect(JSON.stringify(tool.schema)).not.toContain("x-poppy-pack");
  // "añade dos gyozas": nothing sent, and the model is told the pack size.
  const unclear = await tool.execute({
    slot_id: "sat-1230",
    add: [{ dish_id: "pork-gyoza", quantity: 2 }],
    user_counted: "unclear",
  });
  expect(unclear).toMatchObject({
    status: "not_sent",
    reason: "unit_unclear",
    packs: [{ item: "pork-gyoza", pack_size: 6, unit: "piece", counted: 2 }],
  });
  // The rest of the request is kept for after the answer.
  expect(JSON.stringify(unclear)).toMatch(/other changes/);
  expect(o.request).not.toHaveBeenCalled();
  // Two pieces aren't a whole pack: asked about too, never rounded.
  expect(
    await tool.execute({
      add: [{ dish_id: "pork-gyoza", quantity: 2 }],
      user_counted: "pieces",
    }),
  ).toMatchObject({ reason: "unit_unclear", packs: [{ pack_size: 6 }] });
  expect(o.request).not.toHaveBeenCalled();
  // "dos raciones": sent as asked, without the agent's own field.
  await tool.execute({
    slot_id: "sat-1230",
    add: [{ dish_id: "pork-gyoza", quantity: 2 }],
    user_counted: "packs",
  });
  expect(o.request).toHaveBeenLastCalledWith(
    base + "/change",
    "POST",
    { slot_id: "sat-1230", add: [{ dish_id: "pork-gyoza", quantity: 2 }] },
    [],
  );
  // The field is required, whatever the request holds.
  await expect(
    tool.execute({ add: [{ dish_id: "pork-gyoza", quantity: 2 }] }),
  ).rejects.toThrow();
});
it("turns pieces that make whole packs into packs, and checks the Company's bounds after", async () => {
  const o = options(true),
    tool = openApiTools(packed(), base + "/openapi.json", o).propose!;
  // "añade 12 gyozas": two packs of six, and the edamame as it was.
  await tool.execute({
    add: [
      { dish_id: "pork-gyoza", quantity: 12 },
      { dish_id: "edamame", quantity: 1 },
    ],
    user_counted: "pieces",
  });
  expect(o.request).toHaveBeenLastCalledWith(
    base + "/change",
    "POST",
    {
      add: [
        { dish_id: "pork-gyoza", quantity: 2 },
        { dish_id: "edamame", quantity: 1 },
      ],
    },
    [],
  );
  expect(o.trace).toHaveBeenCalledWith(
    "propose · pieces counted as whole packs",
  );
  // The model may give pieces up to the Company's bound in packs.
  expect(
    (
      tool.schema as {
        properties: {
          add: { items: { properties: { quantity: { maximum: number } } } };
        };
      }
    ).properties.add.items.properties.quantity.maximum,
  ).toBe(30);
  // Past the Company's own bound once counted in packs, or in packs given
  // past it: refused before anything is sent.
  o.request.mockClear();
  for (const input of [
    { add: [{ dish_id: "pork-gyoza", quantity: 36 }], user_counted: "pieces" },
    { add: [{ dish_id: "pork-gyoza", quantity: 6 }], user_counted: "packs" },
    { add: [{ dish_id: "edamame", quantity: 12 }], user_counted: "pieces" },
  ])
    await expect(tool.execute(input)).rejects.toThrow();
  expect(o.request).not.toHaveBeenCalled();
  // No item sold in packs: what was counted doesn't matter.
  await tool.execute({ slot_id: "sun-1300", user_counted: "unclear" });
  await tool.execute({
    add: [{ dish_id: "edamame", quantity: 2 }],
    user_counted: "unclear",
  });
  expect(o.request).toHaveBeenCalledTimes(2);
});
it("reads one pack size for every item, and skips an operation whose pack annotation it can't read", () => {
  const o = options(true);
  const one = openApiTools(
    packed({ size: 4, unit: "slice" }),
    base + "/openapi.json",
    o,
  ).propose!;
  expect(one.description).toMatch(/4/);
  for (const pack of [
    { size: 1, unit: "piece" },
    { size: 6 },
    { size: 6, unit: "piece", extra: true },
    { by: "dish_id", sizes: { tofu: 6 }, unit: "piece" },
    { by: "missing", sizes: { "pork-gyoza": 6 }, unit: "piece" },
    { by: "dish_id", sizes: { "pork-gyoza": 2.5 }, unit: "piece" },
    { size: 6, unit: "<b>" },
    "six",
  ])
    expect(
      openApiTools(packed(pack), base + "/openapi.json", o).propose,
    ).toBeUndefined();
});

it("keeps an operation whose field has a pattern, without compiling or forwarding it", async () => {
  const keyed = structuredClone(proposal) as typeof proposal & {
    requestBody: {
      content: {
        "application/json": {
          schema: { properties: Record<string, unknown>; required: string[] };
        };
      };
    };
  };
  const schema = keyed.requestBody.content["application/json"].schema;
  schema.properties.idempotency_key = {
    type: "string",
    minLength: 8,
    maxLength: 80,
    pattern: "^[A-Za-z0-9_-]+$",
  };
  schema.required.push("idempotency_key");
  const o = options(true);
  const tools = openApiTools(
    { paths: { "/change": { post: keyed } } },
    base + "/openapi.json",
    o,
  );
  expect(Object.keys(tools)).toEqual(["propose"]);
  expect(JSON.stringify(tools.propose!.schema)).not.toContain("pattern");
  // The Company enforces its pattern; the client only keeps its bounds.
  await tools.propose!.execute({ quantity: 1, idempotency_key: "not valid!" });
  expect(o.request).toHaveBeenCalledTimes(1);
  await expect(
    tools.propose!.execute({ quantity: 1, idempotency_key: "short" }),
  ).rejects.toThrow();
  // A pattern that isn't a bounded string still drops the operation.
  schema.properties.idempotency_key = { type: "string", pattern: { evil: 1 } };
  expect(
    Object.keys(
      openApiTools(
        { paths: { "/change": { post: keyed } } },
        base + "/openapi.json",
        options(true),
      ),
    ),
  ).toEqual([]);
});
it.each([
  "/oauth/token",
  "/agent/keys",
  "/api/account/operations/id/confirm",
  "/api/account/operations/id/cancel",
  "/control/action",
  "//evil.example/x",
  "/api/../oauth/token",
  "/api/%2e%2e/x",
  "/api/x?url=evil",
])("excludes control and unsafe endpoints: %s", (path) => {
  expect(
    Object.keys(
      openApiTools(
        { paths: { [path]: { post: proposal, get: { operationId: "read" } } } },
        base + "/openapi.json",
        options(true),
      ),
    ),
  ).toEqual([]);
});
it("cannot hide control endpoints in an OpenAPI server base path", () => {
  for (const url of [base + "/oauth", base + "/api/account/operations"])
    expect(
      Object.keys(
        openApiTools(
          { servers: [{ url }], paths: { "/x/confirm": { post: proposal } } },
          base + "/openapi.json",
          options(true),
        ),
      ),
    ).toEqual([]);
});
it("resolves relative servers[].url against specUrl while keeping safety checks", async () => {
  const o = options();
  const rootRelative = openApiTools(
    {
      servers: [{ url: "/api/v1" }],
      paths: { "/orders": { get: { operationId: "orders" } } },
    },
    base + "/openapi.json",
    o,
  );
  await rootRelative.orders!.execute();
  expect(o.request).toHaveBeenCalledWith(
    base + "/api/v1/orders",
    "GET",
    undefined,
    [],
  );

  const o2 = options();
  const pathRelative = openApiTools(
    {
      servers: [{ url: "v2" }],
      paths: { "/orders": { get: { operationId: "orders" } } },
    },
    base + "/docs/openapi.json",
    o2,
  );
  await pathRelative.orders!.execute();
  expect(o2.request).toHaveBeenCalledWith(
    base + "/docs/v2/orders",
    "GET",
    undefined,
    [],
  );

  for (const url of [
    "//evil.example/api",
    "//user:pass@company.example/api",
    "/api?x=1",
    "/api#frag",
    "/api/%2f",
  ])
    expect(() =>
      openApiTools(
        { servers: [{ url }], paths: {} },
        base + "/openapi.json",
        options(),
      ),
    ).toThrow();

  for (const url of ["/oauth", "/api/../oauth"])
    expect(
      Object.keys(
        openApiTools(
          { servers: [{ url }], paths: { "/x/confirm": { post: proposal } } },
          base + "/openapi.json",
          options(true),
        ),
      ),
    ).toEqual([]);
});

it("rejects cross-origin servers and credentials", () => {
  for (const url of [
    "https://evil.example",
    "https://user:pass@company.example",
  ])
    expect(() =>
      openApiTools(
        { servers: [{ url }], paths: {} },
        base + "/openapi.json",
        options(),
      ),
    ).toThrow();
});
it("omits unsupported references, nested schemas, headers and parameter collisions", () => {
  const get = (schema: unknown) => ({
    get: {
      operationId: "read",
      parameters: [{ name: "value", in: "query", schema }],
    },
  });
  for (const item of [
    get({ $ref: "#/components/schemas/X" }),
    get({ type: "array", items: { type: "string" } }),
    {
      get: {
        operationId: "read",
        parameters: [
          { name: "auth", in: "header", schema: { type: "string" } },
        ],
      },
    },
    {
      get: {
        operationId: "read",
        parameters: [
          { name: "id", in: "query", schema: { type: "string" } },
          { name: "id", in: "path", schema: { type: "string" } },
        ],
      },
    },
  ])
    expect(
      Object.keys(
        openApiTools(
          { paths: { "/read": item } },
          base + "/openapi.json",
          options(),
        ),
      ),
    ).toEqual([]);
});
it("does not let duplicate operation IDs overwrite tool authority", () =>
  expect(
    Object.keys(
      openApiTools(
        {
          paths: {
            "/one": { get: { operationId: "same" } },
            "/two": { get: { operationId: "same" } },
          },
        },
        base + "/openapi.json",
        options(),
      ),
    ),
  ).toEqual([]));
it("bounds generated tools and forwards declared scopes", async () => {
  const o = options();
  const paths = Object.fromEntries(
    Array.from({ length: 30 }, (_, i) => [
      "/p" + i,
      { get: { operationId: "tool" + i, "x-poppy-scopes": ["poppy:read"] } },
    ]),
  );
  const tools = openApiTools({ paths }, base + "/openapi.json", o);
  expect(Object.keys(tools)).toHaveLength(24);
  await tools.tool0!.execute();
  expect(o.request).toHaveBeenCalledWith(base + "/p0", "GET", undefined, [
    "poppy:read",
  ]);
});

it("skips protocol headers a 1.0 contract documents, including by local reference, and refuses other headers", async () => {
  const versionRef = { $ref: "#/components/parameters/PoppyVersion" };
  const spec = {
    servers: [{ url: base }],
    components: {
      parameters: {
        PoppyVersion: {
          name: "Poppy-Version",
          in: "header",
          required: true,
          schema: { type: "string" },
        },
        Sku: {
          name: "sku",
          in: "path",
          required: true,
          schema: { type: "string" },
        },
        Tenant: { name: "X-Tenant", in: "header", schema: { type: "string" } },
        Chained: { $ref: "#/components/parameters/Sku" },
      },
    },
    paths: {
      "/api/whoami": {
        get: { operationId: "whoami", parameters: [versionRef] },
      },
      "/api/products/{sku}": {
        get: {
          operationId: "product",
          parameters: [versionRef, { $ref: "#/components/parameters/Sku" }],
        },
      },
      "/api/tenant": {
        get: {
          operationId: "tenant",
          parameters: [{ $ref: "#/components/parameters/Tenant" }],
        },
      },
      "/api/chained/{sku}": {
        get: {
          operationId: "chained",
          parameters: [{ $ref: "#/components/parameters/Chained" }],
        },
      },
      "/api/remote": {
        get: {
          operationId: "remote",
          parameters: [{ $ref: "https://evil.example/p.json#/x" }],
        },
      },
    },
  };
  const o = options();
  const tools = openApiTools(spec, `${base}/openapi.json`, o);
  expect(Object.keys(tools).sort()).toEqual(["product", "whoami"]);
  // The model never sees Poppy-Version; the path parameter resolves.
  expect(tools.whoami!.schema.properties).toEqual({});
  expect(Object.keys(tools.product!.schema.properties as object)).toEqual([
    "sku",
  ]);
  await tools.product!.execute({ sku: "shell" });
  expect(o.request).toHaveBeenCalledWith(
    `${base}/api/products/shell`,
    "GET",
    undefined,
    [],
  );
});
