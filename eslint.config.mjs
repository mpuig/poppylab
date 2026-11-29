import js from "@eslint/js";
import tseslint from "typescript-eslint";

const internalSourceImportMessage =
  "Import from the package's public entry points instead of internal src/ paths.";

const restrictedInternalImportPatterns = [
  {
    regex: "^@poppy-lab/[^/]+/src(?:/|$)",
    message: internalSourceImportMessage,
  },
  {
    regex: "^\\.\\.?/(?:.*/)?packages/[^/]+/src(?:/|$)",
    message: internalSourceImportMessage,
  },
];

const restrictedInternalDynamicImports = [
  {
    selector:
      "ImportExpression[source.value=/^@poppy-lab\\/[^/]+\\/src(?:\\/|$)/]",
    message: internalSourceImportMessage,
  },
  {
    selector:
      "ImportExpression[source.value=/^\\.\\.?\\/(?:.*\\/)?packages\\/[^/]+\\/src(?:\\/|$)/]",
    message: internalSourceImportMessage,
  },
  {
    selector:
      "TSImportType[source.value=/^(?:@poppy-lab\\/[^/]+|\\.\\.?\\/(?:.*\\/)?packages\\/[^/]+)\\/src(?:\\/|$)/]",
    message: internalSourceImportMessage,
  },
];

const restrictedSiblingPackageImportPatterns = [
  ...restrictedInternalImportPatterns,
  {
    regex: "^(?:\\.\\./){2,}[^/.][^/]*/src(?:/|$)",
    message: internalSourceImportMessage,
  },
];

const restrictedSiblingPackageDynamicImports = [
  ...restrictedInternalDynamicImports,
  {
    selector:
      "ImportExpression[source.value=/^(?:\\.\\.\\/){2,}[^/.][^/]*\\/src(?:\\/|$)/]",
    message: internalSourceImportMessage,
  },
  {
    selector:
      "TSImportType[source.value=/^(?:\\.\\.\\/){2,}[^/.][^/]*\\/src(?:\\/|$)/]",
    message: internalSourceImportMessage,
  },
];

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/.next/**",
      "**/dist/**",
      "**/next-env.d.ts",
      "**/.open-next/**",
      "**/.wrangler/**",
      "**/test-results/**",
      "**/src/site/app-script.ts",
    ],
  },
  {
    // Juniper's customer website runs in the browser.
    files: ["apps/*/src/site/app.js"],
    languageOptions: {
      globals: {
        window: "readonly",
        document: "readonly",
        location: "readonly",
        fetch: "readonly",
        FormData: "readonly",
        AbortSignal: "readonly",
        Intl: "readonly",
        requestAnimationFrame: "readonly",
        setInterval: "readonly",
      },
    },
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts", "**/*.tsx"],
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_" },
      ],
    },
  },
  {
    files: [
      "**/*.ts",
      "**/*.tsx",
      "**/*.js",
      "**/*.jsx",
      "**/*.mjs",
      "**/*.cjs",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: restrictedInternalImportPatterns,
        },
      ],
      "no-restricted-syntax": ["error", ...restrictedInternalDynamicImports],
    },
  },
  {
    files: [
      "packages/**/*.ts",
      "packages/**/*.tsx",
      "packages/**/*.js",
      "packages/**/*.jsx",
      "packages/**/*.mjs",
      "packages/**/*.cjs",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: restrictedSiblingPackageImportPatterns,
        },
      ],
      "no-restricted-syntax": [
        "error",
        ...restrictedSiblingPackageDynamicImports,
      ],
    },
  },
  {
    // The agent's core offers the Companies a channel configures
    // (`companies`, `company-catalog.ts`), never the lab's own list. Only
    // its tests and their fixtures read the lab's, as the playground does.
    files: ["packages/pap-agent/src/**/*.ts"],
    ignores: [
      "packages/pap-agent/src/**/*.test.ts",
      "packages/pap-agent/src/**/*-fixture.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: restrictedSiblingPackageImportPatterns,
          paths: [
            {
              name: "@poppy-lab/pap-core",
              importNames: ["labSites", "labCatalog"],
              message:
                "pap-agent reads the configured catalog (companyCatalog in company-catalog.ts), never the lab's list: a channel passes it as `companies`.",
            },
          ],
        },
      ],
    },
  },
  {
    files: [
      "packages/pap-agent/src/api-http.ts",
      "packages/pap-agent/src/agent-account-http.ts",
      "packages/pap-agent/src/api-contract/**",
    ],
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/consistent-type-assertions": [
        "error",
        { assertionStyle: "never" },
      ],
    },
  },
);
