import { expect, it, vi } from "vitest";
import {
  projectionRef,
  projectMeasure,
  type Projection,
} from "./native-projection";
import { connected } from "./company-fixture";
vi.mock("./agent-keys", () => ({
  identity: async () => ({ privateKey: { d: "c3ludGhldGlj" } }),
}));

const projection = {
  path: ["data", "rows", { key: "row_id", equals: "selected" }],
  field: "total_cents",
  unit: "UScents",
  label: { from: "root", field: "currency", equals: "USD" },
} as const satisfies Projection;

it("keys equal amounts by the selected row, grant and contract, not descriptor key order", async () => {
  const at = {
    ...connected("https://company.example", "Example", "demo:read"),
    incarnation: "one",
    companyAccount: "private",
  };
  const ref = (key: string, contract = "v1") =>
    projectionRef(at, "list", contract, {
      ...projection,
      path: ["data", "rows", { equals: key, key: "row_id" }],
    });
  const first = await ref("selected");
  expect(first).toMatch(/^[a-zA-Z0-9_-]{43}$/);
  expect(await projectionRef(at, "list", "v1", projection)).toBe(first);
  expect(await ref("other")).not.toBe(first);
  expect(await ref("selected", "v2")).not.toBe(first);
  at.incarnation = "two";
  expect(await ref("selected")).not.toBe(first);
});

it("ignores unrelated nested terms text but never projects an operation envelope", () => {
  expect(
    projectMeasure(
      { ...output(), details: { terms: "unrelated" } },
      projection,
    ),
  ).toEqual({ total_cents: 3700, unit: "UScents" });
  for (const extra of [
    { terms: "operation" },
    { details: { terms: { amount: 10 } } },
    { details: { error: "unknown" } },
  ])
    expect(
      projectMeasure({ ...output(), ...extra }, projection),
    ).toBeUndefined();
});

const selected = { row_id: "selected", total_cents: 3700 };
const other = { row_id: "other", total_cents: 8900 };
const output = (rows: readonly unknown[] = [other, selected]) => ({
  currency: "USD",
  total_cents: 123,
  data: { rows },
});

it("selects the contracted row regardless of order or repeated numbers and copies no row IDs", () => {
  const repeated = { ...other, total_cents: selected.total_cents };
  for (const rows of [
    [other, selected],
    [selected, other],
    [repeated, selected],
  ])
    expect(projectMeasure(output(rows), projection)).toEqual({
      total_cents: 3700,
      unit: "UScents",
    });
});

it("declines missing or duplicate string matches, even when the values agree", () => {
  for (const rows of [[other], [], [selected, { ...selected }]])
    expect(projectMeasure(output(rows), projection)).toBeUndefined();
  expect(
    projectMeasure(output([{ ...selected, row_id: 3 }]), {
      ...projection,
      path: ["data", "rows", { key: "row_id", equals: "3" }],
    }),
  ).toBeUndefined();
});

it("checks the label at the selected nested record without falling back to the root", () => {
  const contract: Projection = {
    ...projection,
    path: [...projection.path, "details"],
    label: { ...projection.label, from: "record" },
  };
  for (const currency of ["USD", "usd", "EUR", undefined]) {
    const details = {
      total_cents: -3700,
      ...(currency === undefined ? {} : { currency }),
    };
    const body = output([{ ...selected, details }]);
    expect(projectMeasure(body, contract)).toEqual(
      currency === "USD" ? { total_cents: -3700, unit: "UScents" } : undefined,
    );
  }
  expect(
    projectMeasure({ ...output(), currency: "EUR" }, projection),
  ).toBeUndefined();
});

it("requires a unique row at each selector and supports a flat root record", () => {
  const contract: Projection = {
    ...projection,
    path: [...projection.path, "entries", { key: "kind", equals: "current" }],
  };
  const current = { kind: "current", total_cents: 0 };
  expect(
    projectMeasure(output([{ ...selected, entries: [current] }]), contract),
  ).toEqual({ total_cents: 0, unit: "UScents" });
  expect(
    projectMeasure(
      output([{ ...selected, entries: [current, current] }]),
      contract,
    ),
  ).toBeUndefined();
  expect(projectMeasure(output(), { ...projection, path: [] })).toEqual({
    total_cents: 123,
    unit: "UScents",
  });
});

it("rejects malformed selectors, indexes, and path expressions", () => {
  const segments: unknown[] = [
    0,
    "0",
    null,
    [],
    {},
    { key: "row_id" },
    { key: 5, equals: "selected" },
    { key: "row_id", equals: 5 },
    { key: "row_id", equals: "selected", extra: true },
  ];
  for (const segment of segments) {
    const malformed = { ...projection, path: ["data", "rows", segment] };
    expect(projectMeasure(output(), malformed as Projection)).toBeUndefined();
  }
  for (const segment of ["0", "rows[0]", "rows.total_cents", "*"])
    expect(
      projectMeasure(
        { ...output(), [segment]: selected },
        {
          ...projection,
          path: [segment],
        },
      ),
    ).toBeUndefined();
});

it("rejects private and prototype/control keys for path, selectors, measures, and labels", () => {
  for (const key of [
    "metadata",
    "account_number",
    "error",
    "constructor",
    "__proto__",
    "prototype",
  ]) {
    expect(
      projectMeasure(
        { ...output(), [key]: output().data },
        {
          ...projection,
          path: [key, ...projection.path.slice(1)],
        },
      ),
    ).toBeUndefined();
    expect(
      projectMeasure(output([{ ...selected, [key]: "selected" }]), {
        ...projection,
        path: ["data", "rows", { key, equals: "selected" }],
      }),
    ).toBeUndefined();
    expect(
      projectMeasure(output([{ ...selected, [key]: 3700 }]), {
        ...projection,
        field: key,
      }),
    ).toBeUndefined();
    expect(
      projectMeasure(
        { ...output(), [key]: "USD" },
        {
          ...projection,
          label: { ...projection.label, field: key },
        },
      ),
    ).toBeUndefined();
  }
  expect(
    projectMeasure(
      { ...output(), metadata: { password: "private" } },
      projection,
    ),
  ).toEqual({ total_cents: 3700, unit: "UScents" });
});

it("rejects missing, fractional, unsafe, or coerced values and unrenderable units", () => {
  for (const total_cents of [
    null,
    3.7,
    Number.MAX_SAFE_INTEGER + 1,
    "3700",
    undefined,
  ])
    expect(
      projectMeasure(
        output([
          {
            row_id: "selected",
            ...(total_cents === undefined ? {} : { total_cents }),
          },
        ]),
        projection,
      ),
    ).toBeUndefined();
  expect(
    projectMeasure(output(), { ...projection, unit: "US cents" }),
  ).toBeUndefined();
});

it("rejects invalid structure anywhere, without invoking accessors or proxy traps", () => {
  const getter = vi.fn(() => 3700);
  const ownKeys = vi.fn(() => []);
  const proxy = new Proxy({}, { ownKeys });
  for (const extra of [
    {
      get amount() {
        return getter();
      },
    },
    proxy,
    { error: "read failed" },
    { text: "é".repeat(9_000) },
  ])
    expect(projectMeasure({ ...output(), extra }, projection)).toBeUndefined();
  expect(
    projectMeasure(output(), {
      ...projection,
      path: [
        "data",
        "rows",
        {
          get key() {
            return String(getter());
          },
          equals: "selected",
        },
      ],
    }),
  ).toBeUndefined();
  expect(getter).not.toHaveBeenCalled();
  expect(ownKeys).not.toHaveBeenCalled();
});
