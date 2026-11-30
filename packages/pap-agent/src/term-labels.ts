/**
 * The Company's own names for the fields of an operation's terms, from what
 * it publishes: its OpenAPI description of the answer that carries the
 * operation (Operations v3 §4, `403 approval_required`), whose
 * `operation.terms` properties each have a `title`. A Personal Agent then
 * labels the terms it shows with the Company's words rather than its
 * field names (`termLabel` in `operation-presentation.ts`). The fields of
 * an object among the terms (a flight's `from` and `to`) are named the
 * same way, one level down.
 *
 * Company content: a label is shown as text and never read as an
 * instruction. Only a title that is one short line is kept, for at most
 * 64 fields an operation. A description is no label: it is a sentence
 * about the field ("Whole USD cents…"), not its name. Plain data and no I/O.
 */
export type TermLabels = Record<string, string>;

const obj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const FIELD = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
/** At most this many labels an operation, each at most this long. */
export const MAX_LABELS = 64,
  MAX_LABEL_LENGTH = 60;
const LINE = new RegExp(
  `^[^\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]{1,${MAX_LABEL_LENGTH}}$`,
  "u",
);

/** A schema, or the one a local `#/components/schemas/…` reference names. */
function schemaAt(spec: Record<string, unknown>, value: unknown) {
  if (!obj(value) || typeof value.$ref !== "string") return value;
  const m = /^#\/components\/schemas\/([A-Za-z0-9._-]{1,64})$/.exec(value.$ref);
  const components = obj(spec.components) ? spec.components : undefined;
  const schemas =
    components && obj(components.schemas) ? components.schemas : {};
  const target =
    m && Object.hasOwn(schemas, m[1]!) ? schemas[m[1]!] : undefined;
  // One level only: a reference to a reference isn't followed.
  return obj(target) && target.$ref === undefined ? target : undefined;
}

/** The titled fields of one terms schema, and of its objects' fields. */
function labelsOf(spec: Record<string, unknown>, terms: unknown) {
  const labels: TermLabels = Object.create(null) as TermLabels;
  const schema = schemaAt(spec, terms);
  const own = obj(schema) && obj(schema.properties) ? schema.properties : {};
  const fields = (properties: unknown) =>
    obj(properties)
      ? Object.entries(properties)
          .slice(0, MAX_LABELS)
          .flatMap(([key, raw]) => {
            const field = schemaAt(spec, raw);
            return FIELD.test(key) && obj(field) ? [[key, field] as const] : [];
          })
      : [];
  const take = (key: string, field: Record<string, unknown>) => {
    const title =
      typeof field.title === "string" ? field.title.trim() : undefined;
    if (title && LINE.test(title) && Object.keys(labels).length < MAX_LABELS)
      labels[key] = title;
  };
  // The terms' own fields first. A field of an object among them is named
  // only when no field of the terms has its key, titled or not: a nested
  // title never labels a field of the terms' own.
  const top = fields(own);
  for (const [key, field] of top) take(key, field);
  for (const [, field] of top)
    if (field.type === "object")
      for (const [key, inner] of fields(field.properties))
        if (!Object.hasOwn(own, key) && !(key in labels)) take(key, inner);
  return labels;
}

/** Where an operation's endpoint is, and the names of its terms' fields. */
type Route = { method: "POST"; path: RegExp; labels: TermLabels };

/**
 * The names a Company's OpenAPI description gives its operations' terms,
 * by endpoint. `base` is the path its `servers` URL starts every path
 * with. Nothing for a description that names none.
 */
export function termLabelRoutes(spec: unknown, base = ""): Route[] {
  if (!obj(spec) || !obj(spec.paths)) return [];
  const prefix = base.replace(/\/$/, "");
  const routes: Route[] = [];
  for (const [path, item] of Object.entries(spec.paths).slice(0, 64)) {
    if (!obj(item) || !obj(item.post) || !path.startsWith("/")) continue;
    const responses = item.post.responses;
    const refused = obj(responses) ? responses["403"] : undefined;
    const content = obj(refused) ? refused.content : undefined;
    const media = obj(content) ? content["application/json"] : undefined;
    const body = schemaAt(spec, obj(media) ? media.schema : undefined);
    const operation = schemaAt(
      spec,
      obj(body) && obj(body.properties) ? body.properties.operation : undefined,
    );
    const terms =
      obj(operation) && obj(operation.properties)
        ? operation.properties.terms
        : undefined;
    const labels = labelsOf(spec, terms);
    if (!Object.keys(labels).length) continue;
    const pattern = (prefix + path)
      .split(/\{[^{}/]+\}/)
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("[^/]+");
    routes.push({ method: "POST", path: new RegExp(`^${pattern}$`), labels });
  }
  return routes;
}

/** The names for the terms of an operation this request was answered with. */
export function termLabelsAt(
  routes: readonly Route[],
  url: string,
  method: string,
): TermLabels | undefined {
  const path = new URL(url).pathname;
  const route = routes.find((r) => r.method === method && r.path.test(path));
  return route ? { ...route.labels } : undefined;
}
