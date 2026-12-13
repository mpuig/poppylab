/**
 * Architectural boundary checks for `@poppy-lab/pap-agent` and workspace
 * package boundaries:
 * - Every subpath imported across `apps/`, `packages/`, and `scripts/` is
 *   declared in `package.json` `exports` and points to an existing file.
 * - Every declared export points to an existing file, and no stale unimported
 *   exports linger outside the intentional public entry allowlist.
 * - Test-only entry points (`./testing`, `./openapi`) are never imported from
 *   production (non-test) files.
 * - No file outside a package reaches into `packages/<pkg>/src/**` via a
 *   relative import, and `eslint.config.mjs` enforces both package import
 *   boundaries and assertion-free HTTP boundary files.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const PACKAGE_NAME = "@poppy-lab/pap-agent";
const PACKAGE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const REPO_ROOT = path.resolve(PACKAGE_DIR, "../..");
const SCAN_ROOTS = ["apps", "packages", "scripts"] as const;
const IGNORED_DIRS = new Set([
  "node_modules",
  ".next",
  ".open-next",
  ".wrangler",
  "dist",
  "test-results",
  "coverage",
]);
const SOURCE_FILE_RE = /\.[cm]?[jt]sx?$/;
const TEST_FILE_RE = /\.(?:test|spec|e2e)\.[cm]?[jt]sx?$|\/e2e\//;
const VI_MOCK_METHODS = new Set([
  "mock",
  "doMock",
  "unmock",
  "doUnmock",
  "importActual",
  "importMock",
]);

/**
 * Intentional public entry points that may remain exported even when not
 * directly imported inside this monorepo.
 */
const PUBLIC_ENTRY_ALLOWLIST = new Set([
  ".",
  "./api-contract",
  "./openapi.json",
  "./testing",
]);

/** Entry points that must only be imported by test files. */
const TEST_ONLY_SUBPATHS = new Set(["./testing", "./openapi"]);

type PackageManifest = {
  exports: Record<string, string>;
};

function loadPackageExports(): Record<string, string> {
  const manifest = JSON.parse(
    readFileSync(path.join(PACKAGE_DIR, "package.json"), "utf8"),
  ) as PackageManifest;
  return manifest.exports;
}

function collectSourceFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      collectSourceFiles(path.join(dir, entry.name), out);
    } else if (entry.isFile() && SOURCE_FILE_RE.test(entry.name)) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

function toSubpath(specifier: string): string | undefined {
  if (specifier === PACKAGE_NAME) return ".";
  if (specifier.startsWith(`${PACKAGE_NAME}/`)) {
    return `./${specifier.slice(PACKAGE_NAME.length + 1)}`;
  }
  return undefined;
}

function extractModuleSpecifiers(filePath: string, source: string): string[] {
  const sourceFile = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const specifiers = new Set<string>();

  const record = (node: ts.Node | undefined) => {
    if (!node || !ts.isStringLiteralLike(node)) return;
    specifiers.add(node.text);
  };

  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      record(node.moduleSpecifier);
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument)
    ) {
      record(node.argument.literal);
    } else if (ts.isCallExpression(node) && node.arguments.length > 0) {
      const expr = node.expression;
      if (expr.kind === ts.SyntaxKind.ImportKeyword) {
        record(node.arguments[0]);
      } else if (ts.isIdentifier(expr) && expr.text === "require") {
        record(node.arguments[0]);
      } else if (
        ts.isPropertyAccessExpression(expr) &&
        ts.isIdentifier(expr.expression) &&
        expr.expression.text === "vi" &&
        VI_MOCK_METHODS.has(expr.name.text)
      ) {
        record(node.arguments[0]);
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return [...specifiers];
}

function isTestFile(repoRelativePath: string): boolean {
  return TEST_FILE_RE.test(repoRelativePath.replaceAll(path.sep, "/"));
}

function scanWorkspaceImports(): {
  importsBySubpath: Map<string, string[]>;
  relativePackageSourceImports: Array<{
    file: string;
    specifier: string;
    target: string;
  }>;
} {
  const importsBySubpath = new Map<string, string[]>();
  const relativePackageSourceImports: Array<{
    file: string;
    specifier: string;
    target: string;
  }> = [];

  for (const root of SCAN_ROOTS) {
    for (const filePath of collectSourceFiles(path.join(REPO_ROOT, root))) {
      const source = readFileSync(filePath, "utf8");
      const relPath = path
        .relative(REPO_ROOT, filePath)
        .replaceAll(path.sep, "/");
      const sourcePkg = /^packages\/([^/]+)\//.exec(relPath)?.[1];

      for (const specifier of extractModuleSpecifiers(filePath, source)) {
        const subpath = toSubpath(specifier);
        if (subpath) {
          const files = importsBySubpath.get(subpath) ?? [];
          files.push(relPath);
          importsBySubpath.set(subpath, files);
          continue;
        }

        if (!specifier.startsWith("./") && !specifier.startsWith("../")) {
          continue;
        }
        const target = path
          .relative(REPO_ROOT, path.resolve(path.dirname(filePath), specifier))
          .replaceAll(path.sep, "/");
        const targetPkg = /^packages\/([^/]+)\/src(?:\/|$)/.exec(target)?.[1];
        if (targetPkg && targetPkg !== sourcePkg) {
          relativePackageSourceImports.push({
            file: relPath,
            specifier,
            target,
          });
        }
      }
    }
  }
  return { importsBySubpath, relativePackageSourceImports };
}

describe("@poppy-lab/pap-agent package exports", () => {
  const packageExports = loadPackageExports();
  const { importsBySubpath: workspaceImports, relativePackageSourceImports } =
    scanWorkspaceImports();

  it("declares every imported subpath in package.json exports and points to existing files", () => {
    expect(workspaceImports.size).toBeGreaterThan(0);

    const missingExports: Array<{ subpath: string; files: string[] }> = [];
    const missingTargets: Array<{ subpath: string; target: string }> = [];

    for (const [subpath, files] of [...workspaceImports.entries()].sort()) {
      const target = packageExports[subpath];
      if (!target) {
        missingExports.push({ subpath, files: [...files].sort() });
        continue;
      }
      if (!existsSync(path.resolve(PACKAGE_DIR, target))) {
        missingTargets.push({ subpath, target });
      }
    }

    for (const [subpath, target] of Object.entries(packageExports)) {
      if (!existsSync(path.resolve(PACKAGE_DIR, target))) {
        missingTargets.push({ subpath, target });
      }
    }

    expect(missingExports).toEqual([]);
    expect(missingTargets).toEqual([]);
  });

  it("keeps the run and chat implementation modules behind their facades", () => {
    const modules = {
      runs: ["run-backend", "run-record", "run-operation-merge"],
      chat: ["chat-company-model", "chat-model-policy"],
    };
    const publicFiles = new Set(Object.values(packageExports));
    for (const [facade, internals] of Object.entries(modules)) {
      for (const name of internals) {
        const relative = `./src/${name}.ts`;
        expect(publicFiles.has(relative), relative).toBe(false);
        const filename = path.join(PACKAGE_DIR, relative);
        const specifiers = extractModuleSpecifiers(
          filename,
          readFileSync(filename, "utf8"),
        );
        for (const specifier of specifiers) {
          if (!specifier.startsWith(".")) {
            expect(specifier, relative).not.toBe(`${PACKAGE_NAME}/${facade}`);
            continue;
          }
          const target = path.resolve(path.dirname(filename), specifier);
          expect(target.replace(/\.ts$/, ""), relative).not.toBe(
            path.join(PACKAGE_DIR, "src", facade),
          );
        }
      }
    }
  });

  it("has no stale unimported exports outside the public entry allowlist", () => {
    const staleExports = Object.keys(packageExports)
      .filter(
        (subpath) =>
          !workspaceImports.has(subpath) &&
          !PUBLIC_ENTRY_ALLOWLIST.has(subpath),
      )
      .sort();

    expect(staleExports).toEqual([]);
  });

  it("forbids importing test-only subpaths from production files", () => {
    const violations: Array<{ subpath: string; file: string }> = [];

    for (const subpath of TEST_ONLY_SUBPATHS) {
      for (const file of workspaceImports.get(subpath) ?? []) {
        if (!isTestFile(file)) {
          violations.push({ subpath, file });
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it("forbids relative imports reaching into another package's src/ across the workspace", () => {
    expect(relativePackageSourceImports).toEqual([]);
  });
});

describe("architectural ESLint boundary rules", () => {
  const eslint = new ESLint({ cwd: REPO_ROOT });

  async function lintRuleIds(code: string, repoRelativeFile: string) {
    const [result] = await eslint.lintText(code, {
      filePath: path.join(REPO_ROOT, repoRelativeFile),
    });
    return (result?.messages ?? []).map((message) => message.ruleId);
  }

  it("rejects static, re-exported, dynamic, and type-level relative imports into packages/*/src/**", async () => {
    expect(
      await lintRuleIds(
        'import type { Language } from "../../packages/pap-agent/src/language.ts";\nexport type L = Language;\n',
        "scripts/model-phrases/scenarios.ts",
      ),
    ).toContain("no-restricted-imports");

    expect(
      await lintRuleIds(
        'export { languageOf } from "../../packages/pap-agent/src/language.ts";\n',
        "scripts/model-phrases/checks.ts",
      ),
    ).toContain("no-restricted-imports");

    expect(
      await lintRuleIds(
        'export const load = () => import("../../packages/pap-agent/src/language.ts");\n',
        "scripts/model-phrases/checks.ts",
      ),
    ).toContain("no-restricted-syntax");

    expect(
      await lintRuleIds(
        'export type L = import("../../packages/pap-agent/src/language.ts").Language;\n',
        "scripts/model-phrases/scenarios.ts",
      ),
    ).toContain("no-restricted-syntax");
  });

  it("rejects deep @poppy-lab/*/src/** and sibling-package relative src/** imports", async () => {
    expect(
      await lintRuleIds(
        'import { languageOf } from "@poppy-lab/pap-agent/src/language.ts";\nexport const fn = languageOf;\n',
        "apps/playground/lib/example.ts",
      ),
    ).toContain("no-restricted-imports");

    expect(
      await lintRuleIds(
        'export const load = () => import("@poppy-lab/pap-core/src/index.ts");\n',
        "apps/playground/lib/example.ts",
      ),
    ).toContain("no-restricted-syntax");

    expect(
      await lintRuleIds(
        'import { labSites } from "../../pap-core/src/index.ts";\nexport const fn = labSites;\n',
        "packages/pap-agent/src/example.ts",
      ),
    ).toContain("no-restricted-imports");

    expect(
      await lintRuleIds(
        'export const load = () => import("../../pap-core/src/index.ts");\n',
        "packages/pap-agent/src/example.ts",
      ),
    ).toContain("no-restricted-syntax");
  });

  it("keeps the lab's list of Companies out of the agent's core, outside its tests", async () => {
    for (const name of ["labSites", "labCatalog"])
      expect(
        await lintRuleIds(
          `import { ${name} } from "@poppy-lab/pap-core";\nexport const fn = ${name};\n`,
          "packages/pap-agent/src/example.ts",
        ),
      ).toContain("no-restricted-imports");

    // Nor by a namespace, a re-export or a dynamic import.
    for (const code of [
      'import * as core from "@poppy-lab/pap-core";\nexport const fn = core.labSites;\n',
      'export { labCatalog } from "@poppy-lab/pap-core";\n',
    ])
      expect(
        await lintRuleIds(code, "packages/pap-agent/src/example.ts"),
      ).toContain("no-restricted-imports");
    expect(
      await lintRuleIds(
        'export const load = async () => (await import("@poppy-lab/pap-core")).labSites;\n',
        "packages/pap-agent/src/example.ts",
      ),
    ).toContain("no-restricted-syntax");

    // Nor through a test fixture, which only tests and fixtures import.
    for (const specifier of ["./catalog-fixture", "./catalog-fixture.ts"])
      expect(
        await lintRuleIds(
          `import { labCatalogFixture } from "${specifier}";\nexport const fn = labCatalogFixture;\n`,
          "packages/pap-agent/src/example.ts",
        ),
      ).toContain("no-restricted-imports");
    expect(
      await lintRuleIds(
        'import { labCatalogFixture } from "./catalog-fixture";\nexport const fn = labCatalogFixture;\n',
        "packages/pap-agent/src/example.test.ts",
      ),
    ).toEqual([]);
    expect(
      await lintRuleIds(
        'export * from "./company-fixture";\n',
        "packages/pap-agent/src/testing.ts",
      ),
    ).toEqual([]);

    // The deep-import rule still holds alongside it.
    expect(
      await lintRuleIds(
        'import { languageOf } from "@poppy-lab/pap-agent/src/language.ts";\nexport const fn = languageOf;\n',
        "packages/pap-agent/src/example.ts",
      ),
    ).toContain("no-restricted-imports");

    expect(
      await lintRuleIds(
        'import { labCatalog } from "@poppy-lab/pap-core";\nexport const fn = labCatalog;\n',
        "packages/pap-agent/src/catalog-fixture.ts",
      ),
    ).toEqual([]);
    expect(
      await lintRuleIds(
        'import { labSites } from "@poppy-lab/pap-core";\nexport const fn = labSites;\n',
        "packages/pap-agent/src/example.test.ts",
      ),
    ).toEqual([]);
    expect(
      await lintRuleIds(
        'import { companyProfile } from "@poppy-lab/pap-core";\nexport const fn = companyProfile;\n',
        "packages/pap-agent/src/example.ts",
      ),
    ).toEqual([]);
  });

  it("allows package public exports and intra-package relative imports", async () => {
    expect(
      await lintRuleIds(
        'import type { Language } from "@poppy-lab/pap-agent/language";\nexport type L = Language;\n',
        "scripts/model-phrases/scenarios.ts",
      ),
    ).toEqual([]);

    expect(
      await lintRuleIds(
        'import type { Language } from "./language.ts";\nexport type L = Language;\n',
        "packages/pap-agent/src/example.ts",
      ),
    ).toEqual([]);
  });

  it("forbids non-const type assertions on HTTP boundary files while allowing as const", async () => {
    expect(
      await lintRuleIds(
        "export const read = (value: unknown) => value as string;\n",
        "packages/pap-agent/src/api-http.ts",
      ),
    ).toContain("@typescript-eslint/consistent-type-assertions");

    expect(
      await lintRuleIds(
        "export const read = (value: unknown) => value as never;\n",
        "packages/pap-agent/src/agent-account-http.ts",
      ),
    ).toContain("@typescript-eslint/consistent-type-assertions");

    expect(
      await lintRuleIds(
        "export const read = (value: unknown) => value as string;\n",
        "packages/pap-agent/src/api-contract/schemas.ts",
      ),
    ).toContain("@typescript-eslint/consistent-type-assertions");

    expect(
      await lintRuleIds(
        'export const MODES = ["read", "write"] as const;\n',
        "packages/pap-agent/src/api-http.ts",
      ),
    ).toEqual([]);
  });
});
