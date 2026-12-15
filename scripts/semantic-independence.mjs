/** B0: syntax inventory for manual review. Never imports the scanned modules. */
import { inventory } from "./architecture-sources.mjs";
import console from "node:console";
import process from "node:process";
import ts from "typescript";

const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== "--sites"))
  throw Error("Usage: node scripts/semantic-independence.mjs [--sites]");
const { sources, sourceSha256 } = inventory();
// These are search dimensions, not a classifier for production behavior.
const names =
  /\b(?:juniper|lantern|harborline|fernwick|northwind)\b|(?:grocery|bank|energy|airline|food)-demo\.poppylab\.dev/i;
const textOps = new Set([
  "toLowerCase",
  "toLocaleLowerCase",
  "normalize",
  "startsWith",
  "endsWith",
  "includes",
  "indexOf",
  "match",
  "matchAll",
  "search",
  "replace",
  "replaceAll",
  "split",
]);
const decisions = new Set([
  "taskControlOf",
  "localTaskRoute",
  "topicOf",
  "implicitFollowUp",
  "isBareTaskFollowUp",
  "isTaskCorrection",
  "readContinuingTopic",
  "pointsAt",
  "namedFully",
  "namedBy",
  "promises",
  "asks",
  "spans",
  "receiptMatchesTerms",
  "isVoiceApprovalEligible",
  "voiceDecisionProblem",
  "withoutTerms",
  "topicsOf",
  "unsentFor",
]);
const files = {},
  sites = [],
  totals = {};
for (const [path, source] of sources) {
  const counts = {};
  files[path] = counts;
  function record(node, kind, label) {
    counts[kind] = (counts[kind] ?? 0) + 1;
    totals[kind] = (totals[kind] ?? 0) + 1;
    let scope = node.parent;
    while (
      scope &&
      !(
        ts.isFunctionDeclaration(scope) ||
        ts.isMethodDeclaration(scope) ||
        ts.isVariableDeclaration(scope)
      )
    )
      scope = scope.parent;
    const { line, character } = source.getLineAndCharacterOfPosition(
      node.getStart(source),
    );
    sites.push({
      path,
      line: line + 1,
      column: character + 1,
      scope: scope?.name?.getText(source) ?? null,
      kind,
      label,
    });
  }
  function visit(n) {
    if (ts.isRegularExpressionLiteral(n)) record(n, "regex");
    if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
      const expr = n.expression;
      if (ts.isIdentifier(expr)) {
        if (expr.text === "RegExp") record(n, "regex");
        if (decisions.has(expr.text)) record(n, "reviewCall", expr.text);
      } else if (
        ts.isPropertyAccessExpression(expr) &&
        textOps.has(expr.name.text)
      )
        record(n, "textOrCollectionOp", expr.name.text);
    }
    if (ts.isObjectLiteralExpression(n)) {
      const keys = n.properties
        .map((p) => p.name)
        .filter((k) => k && (ts.isIdentifier(k) || ts.isStringLiteral(k)))
        .map((k) => k.text);
      if (keys.includes("en") && keys.includes("es")) record(n, "localeMap");
    }
    if (
      (ts.isStringLiteralLike(n) ||
        ts.isTemplateLiteralToken(n) ||
        ts.isJsxText(n)) &&
      names.test(n.text)
    )
      record(n, "exampleName");
    ts.forEachChild(n, visit);
  }
  visit(source);
}
const summary = {
  files: sources.size,
  sourceSha256,
  totals,
  filesByKind: Object.fromEntries(
    Object.keys(totals).map((k) => [
      k,
      Object.values(files).filter((row) => row[k]).length,
    ]),
  ),
};
console.log(
  JSON.stringify(
    {
      ...summary,
      ...(args.length
        ? { sites }
        : {
            filesWithHits: Object.fromEntries(
              Object.entries(files).filter(
                ([, row]) => Object.keys(row).length,
              ),
            ),
          }),
    },
    null,
    2,
  ),
);
