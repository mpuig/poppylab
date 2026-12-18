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

const labListMessage =
  "pap-agent reads the configured catalog (companyCatalog in company-catalog.ts), never the lab's list: a channel passes it as `companies`.";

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
    // its tests and their fixtures read the lab's, as the playground does,
    // and no other code reaches a fixture (`testing.ts` is the tests' own
    // entry point). pap-core is imported statically only, so these rules
    // see every name taken from it.
    files: ["packages/pap-agent/src/**/*.ts"],
    ignores: [
      "packages/pap-agent/src/**/*.test.ts",
      "packages/pap-agent/src/**/*-fixture.ts",
      "packages/pap-agent/src/testing.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            ...restrictedSiblingPackageImportPatterns,
            {
              regex: "(?:^|/)[^/]*-fixture(?:\\.ts)?$",
              message:
                "Test fixtures are for tests only: production code doesn't import a *-fixture module.",
            },
          ],
          paths: [
            {
              name: "@poppy-lab/pap-core",
              importNames: [
                "labSites",
                "labCatalog",
                "LAB_COMPANIES",
                "companyById",
              ],
              message: labListMessage,
            },
          ],
        },
      ],
      "no-restricted-syntax": [
        "error",
        ...restrictedSiblingPackageDynamicImports,
        {
          selector: "ImportExpression[source.value='@poppy-lab/pap-core']",
          message: labListMessage,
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
