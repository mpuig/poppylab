/** B1. Inspect syntax and declarations, never load the application modules. */
import console from "node:console";
import { readFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { inventory, root } from "./architecture-sources.mjs";

const group = (path) => path.split("/")[1];
const local = (path) =>
  relative(root, resolve(root, path)).split(sep).join("/");
function exportsOf(sources) {
  const names = new Map();
  for (const pkg of new Set(
    [...sources.keys()].filter((p) => p.startsWith("packages/")).map(group),
  )) {
    const base = `packages/${pkg}`;
    const manifest = JSON.parse(
      readFileSync(join(root, base, "package.json"), "utf8"),
    );
    const entries =
      typeof manifest.exports === "string"
        ? { ".": manifest.exports }
        : manifest.exports;
    for (const [key, path] of Object.entries(entries)) {
      if (typeof path !== "string" || key.includes("*"))
        throw Error(`Unsupported export: ${pkg} ${key}`);
      names.set(manifest.name + key.slice(1), local(join(base, path)));
    }
  }
  return names;
}

function target(from, spec, sources, names) {
  let base;
  if (spec.startsWith(".")) base = local(join(dirname(from), spec));
  else if (spec.startsWith("@/") && from.startsWith("apps/playground/"))
    base = local(join("apps/playground", spec.slice(2)));
  else if (spec.startsWith("@poppy-lab/")) base = names.get(spec);
  else return; // Third-party modules and platform built-ins are outside the map.
  if (!base) throw Error(`Unknown package export: ${spec} in ${from}`);
  if (
    /\.(?:css|json)$/.test(base) ||
    base === "apps/playground/.open-next/worker.js"
  )
    return;
  for (const suffix of [
    "",
    ".ts",
    ".tsx",
    ".js",
    ".jsx",
    "/index.ts",
    "/index.tsx",
  ])
    if (sources.has(base + suffix)) return base + suffix;
  throw Error(`Unresolved source: ${spec} in ${from}`);
}

// Explicit type syntax, including named lists like import { type A, type B }.
function dependency(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    if (!node.moduleSpecifier) return;
    const clause = ts.isImportDeclaration(node) ? node.importClause : node;
    const list = clause?.namedBindings ?? node.exportClause;
    const types =
      clause?.isTypeOnly ||
      (!clause?.name &&
        list?.elements?.length &&
        list.elements.every((e) => e.isTypeOnly));
    return [node.moduleSpecifier.text, types ? "type" : "value"];
  }
  if (ts.isImportTypeNode(node)) {
    if (
      !ts.isLiteralTypeNode(node.argument) ||
      !ts.isStringLiteral(node.argument.literal)
    )
      throw Error("Nonliteral import type");
    return [node.argument.literal.text, "type"];
  }
  if (
    ts.isCallExpression(node) &&
    node.expression.kind === ts.SyntaxKind.ImportKeyword
  ) {
    if (!ts.isStringLiteralLike(node.arguments[0]))
      throw Error("Nonliteral dynamic import");
    return [node.arguments[0].text, "value"];
  }
}

// Two DFS passes: components in the graph of distinct file pairs.
function graph(paths, edges) {
  const outgoing = new Map(paths.map((p) => [p, new Set()]));
  const incoming = new Map(paths.map((p) => [p, new Set()]));
  for (const { from, to } of edges) {
    outgoing.get(from).add(to);
    incoming.get(to).add(from);
  }
  const seen = new Set(),
    order = [],
    cycles = [];
  function visit(p, links, result) {
    if (seen.has(p)) return;
    seen.add(p);
    for (const q of links.get(p)) visit(q, links, result);
    result.push(p);
  }
  for (const p of paths) visit(p, outgoing, order);
  seen.clear();
  for (const p of order.reverse()) {
    if (seen.has(p)) continue;
    const cluster = [];
    visit(p, incoming, cluster);
    if (cluster.length > 1 || outgoing.get(p).has(p))
      cycles.push(cluster.sort());
  }
  return {
    incoming,
    outgoing,
    cycles: cycles.sort((a, b) => b.length - a.length),
  };
}

// Bind only the inventoried files and TypeScript's own standard library.
// This keeps declarations behind re-exports and Pick/Partial, without
// requiring built packages, Next's generated types or an app environment.
function bind(sources, names) {
  const options = {
    target: ts.ScriptTarget.ESNext,
    types: [],
    strict: true,
    jsx: ts.JsxEmit.Preserve,
    noEmit: true,
  };
  const host = ts.createCompilerHost(options);
  const load = host.getSourceFile;
  const lib = dirname(ts.getDefaultLibFilePath(options));
  host.getCurrentDirectory = () => root;
  host.getSourceFile = (path, ...args) =>
    sources.get(local(path)) ??
    (dirname(path) === lib ? load(path, ...args) : undefined);
  host.resolveModuleNames = (specs, from) =>
    specs.map((spec) => {
      const path = target(local(from), spec, sources, names);
      return (
        path && {
          resolvedFileName: join(root, path),
          extension: extname(path),
        }
      );
    });
  return ts.createProgram([...sources.keys()], options, host).getTypeChecker();
}

function writtenProperty(node, checker) {
  let field;
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  )
    field = node.left;
  else if (ts.isDeleteExpression(node)) field = node.expression;
  else if (
    (ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node)) &&
    [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(
      node.operator,
    )
  )
    field = node.operand;
  if (!field || !ts.isPropertyAccessExpression(field)) return;
  const owners = new Set();
  for (const decl of checker.getSymbolAtLocation(field.name)?.declarations ??
    []) {
    const alias = decl.parent?.parent;
    if (!ts.isPropertySignature(decl) || !ts.isTypeAliasDeclaration(alias))
      continue;
    const owner = alias.name.text;
    if (
      ![
        "Run",
        "Connection",
        "Operation",
        "TurnScope",
        "HeldTurn",
        "TaskMemory",
      ].includes(owner)
    )
      continue;
    if (
      !/^packages\/pap-agent\/src\/(?:run-types|chat-turn|task-memory)\.ts$/.test(
        local(decl.getSourceFile().fileName),
      )
    )
      continue;
    owners.add(`${owner}.${field.name.text}`);
  }
  if (owners.size === 1) return [...owners][0];
}

export function measure(sources, names = exportsOf(sources)) {
  const paths = [...sources.keys()].sort(),
    edges = [],
    writes = [],
    spans = [];
  const checker = bind(sources, names);
  for (const from of paths) {
    const file = sources.get(from);
    const line = (pos) => file.getLineAndCharacterOfPosition(pos).line + 1;
    function walk(n) {
      const ref = dependency(n);
      if (ref) {
        const [spec, kind] = ref;
        const to = target(from, spec, sources, names);
        if (to) edges.push({ from, to, kind, line: line(n.getStart(file)) });
      }
      const property = writtenProperty(n, checker);
      if (property) {
        const operator = ts.isDeleteExpression(n)
          ? "delete"
          : ts.tokenToString(
              ts.isBinaryExpression(n) ? n.operatorToken.kind : n.operator,
            );
        writes.push({ from, property, operator, line: line(n.getStart(file)) });
      }
      if (
        (ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) &&
        n.name &&
        n.body
      ) {
        const start = line(n.getStart(file));
        spans.push({
          from,
          name: n.name.getText(file),
          start,
          lines: line(n.end - 1) - start + 1,
        });
      }
      ts.forEachChild(n, walk);
    }
    walk(file);
  }
  const value = graph(
    paths,
    edges.filter((e) => e.kind === "value"),
  );
  const all = graph(paths, edges);
  const cross = {},
    packages = {};
  const files = paths.map((path) => {
    const pkg = group(path);
    packages[pkg] = (packages[pkg] ?? 0) + 1;
    for (const to of value.outgoing.get(path))
      if (group(to) !== pkg) {
        const pair = `${pkg} -> ${group(to)}`;
        cross[pair] = (cross[pair] ?? 0) + 1;
      }
    return {
      path,
      incoming: value.incoming.get(path).size,
      outgoing: value.outgoing.get(path).size,
      allOutgoing: all.outgoing.get(path).size,
    };
  });
  const properties = [...new Set(writes.map((w) => w.property))]
    .sort()
    .map((property) => {
      const sites = writes.filter((w) => w.property === property);
      return {
        property,
        files: new Set(sites.map((w) => w.from)).size,
        sites: sites.length,
      };
    })
    .sort((a, b) => b.files - a.files || b.sites - a.sites);
  const pairs = files.reduce((n, f) => n + f.outgoing, 0);
  const top = (key) =>
    files
      .slice()
      .sort((a, b) => b[key] - a[key])
      .slice(0, 10)
      .map((f) => [f.path, f[key]]);
  const summary = {
    files: paths.length,
    packages,
    valuePairs: pairs,
    typeOnlyPairs: files.reduce((n, f) => n + f.allOutgoing, 0) - pairs,
    crossPackageValuePairs: cross,
    valueCycles: value.cycles,
    cyclesIncludingTypes: all.cycles,
    singlePairCuts: value.cycles.map((cluster) => {
      const inside = cluster.flatMap((from) =>
        [...value.outgoing.get(from)]
          .filter((to) => cluster.includes(to))
          .map((to) => ({ from, to })),
      );
      return inside.filter(
        (cut) =>
          graph(
            cluster,
            inside.filter((pair) => pair !== cut),
          ).cycles.length === 0,
      );
    }),
    mostImported: top("incoming"),
    mostDependencies: top("outgoing"),
    longestDeclarations: spans.sort((a, b) => b.lines - a.lines).slice(0, 10),
    writeSites: writes.length,
    mostDistributed: properties.slice(0, 12),
  };
  return { summary, files, edges, properties, writes };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== "--details"))
    throw Error("Usage: node scripts/architecture-map.mjs [--details]");
  const { sources, sourceSha256 } = inventory();
  const { summary, ...details } = measure(sources);
  console.log(
    JSON.stringify(
      { sourceSha256, ...summary, ...(args.length ? { details } : {}) },
      null,
      2,
    ),
  );
}
