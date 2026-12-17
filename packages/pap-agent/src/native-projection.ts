import { createHmac } from "node:crypto";
import { identity } from "./agent-keys";
import { originOf } from "./connections";
import type { Connection } from "./run-types";
import {
  allowedEvidenceField,
  observation,
  safeStructuredOutput,
} from "./native-evidence";

export type Projection = Readonly<{
  path: readonly (string | { readonly key: string; readonly equals: string })[];
  field: string;
  unit: string;
  label: Readonly<{ from: "root" | "record"; field: string; equals: string }>;
}>;

/** Private identity for the inspected selector, not an OAuth credential or
 * a reference that the model can supply. Row order and value are not keys. */
export async function projectionRef(
  at: Connection,
  operation: string,
  contract: string | undefined,
  projection: Projection,
) {
  if (
    !at.incarnation ||
    !at.companyAccount ||
    !contract ||
    !safeStructuredOutput(projection)
  )
    return;
  const { path, field, unit, label } = projection;
  const tuple = [
    originOf(at),
    at.incarnation,
    at.companyAccount,
    at.consentVersion,
    operation,
    contract,
    path.map((segment) =>
      typeof segment === "string" ? segment : [segment.key, segment.equals],
    ),
    field,
    unit,
    label.from,
    label.field,
    label.equals,
  ];
  const secret = (await identity()).privateKey.d;
  if (!secret) return;
  return createHmac("sha256", Buffer.from(secret, "base64url"))
    .update("poppy-native-source-v1\0")
    .update(JSON.stringify(tuple))
    .digest("base64url");
}

const record = (value: unknown): value is object =>
  value !== null && typeof value === "object" && !Array.isArray(value);

// A segment is a literal property name, never an index or path expression.
const property = (key: unknown): key is string =>
  typeof key === "string" &&
  /^[\p{L}_][\p{L}\p{M}\p{N}_-]{0,255}$/u.test(key) &&
  allowedEvidenceField(key);

function own(value: unknown, key: string): unknown {
  return record(value)
    ? Object.getOwnPropertyDescriptor(value, key)?.value
    : undefined;
}

function uniqueRow(rows: unknown, selector: unknown): object | undefined {
  if (
    !Array.isArray(rows) ||
    !record(selector) ||
    Object.keys(selector).length !== 2
  )
    return;
  const key = own(selector, "key");
  const equals = own(selector, "equals");
  if (!property(key) || typeof equals !== "string" || !equals.length) return;
  let match: object | undefined;
  for (const row of rows as unknown[]) {
    if (!record(row) || own(row, key) !== equals) continue;
    if (match !== undefined) return;
    match = row;
  }
  return match;
}

/** The inspected host contract alone defines the field and its output unit. */
export function projectMeasure(
  output: unknown,
  projection: Projection,
): Record<string, unknown> | undefined {
  if (!safeStructuredOutput(projection) || !safeStructuredOutput(output))
    return;
  const path = own(projection, "path");
  const field = own(projection, "field");
  const unit = own(projection, "unit");
  const label = own(projection, "label");
  const from = own(label, "from");
  const labelField = own(label, "field");
  const equals = own(label, "equals");
  if (
    !Array.isArray(path) ||
    path.length > 8 ||
    !property(field) ||
    typeof unit !== "string" ||
    (from !== "root" && from !== "record") ||
    !property(labelField) ||
    typeof equals !== "string" ||
    !equals.length
  )
    return;

  let selected = output;
  for (const segment of path as unknown[]) {
    selected = property(segment)
      ? own(selected, segment)
      : uniqueRow(selected, segment);
    if (selected === undefined) return;
  }
  if (own(from === "root" ? output : selected, labelField) !== equals) return;
  const value = own(selected, field);
  if (!Number.isSafeInteger(value)) return;
  const projected = { [field]: value, unit };
  return observation("read", projected)?.measure ? projected : undefined;
}
