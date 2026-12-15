import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import { measure } from "./architecture-map.mjs";

const scan = (files, names = {}) =>
  measure(
    new Map(
      Object.entries(files).map(([path, text]) => [
        path,
        ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true),
      ]),
    ),
    new Map(Object.entries(names)),
  );

test("separates value from type-only components, deduplicating file pairs", () => {
  const { summary, edges } = scan(
    {
      "apps/playground/app/page.tsx": `import {b, type T} from '@/lib/a'; import type {C} from '@/lib/a'; import '@/lib/a'; import './style.css';`,
      "apps/playground/lib/a.ts": `export type T=number; export {b} from '@poppy-lab/lab'; export {type C} from './c';`,
      "packages/lab/src/index.ts": `import { type C } from '../../../apps/playground/lib/c'; export const b:C=1;`,
      "apps/playground/lib/c.ts": `export type C=import('./a').T;`,
    },
    { "@poppy-lab/lab": "packages/lab/src/index.ts" },
  );
  assert.equal(edges.length, 7);
  assert.equal(summary.valuePairs, 2);
  assert.equal(summary.typeOnlyPairs, 3);
  assert.deepEqual(summary.crossPackageValuePairs, { "playground -> lab": 1 });
  assert.deepEqual(summary.valueCycles, []);
  assert.deepEqual(summary.cyclesIncludingTypes, [
    [
      "apps/playground/lib/a.ts",
      "apps/playground/lib/c.ts",
      "packages/lab/src/index.ts",
    ],
  ]);
});

test("checks cuts against every cycle, not just a sample path", () => {
  const a = "packages/x/a.ts",
    b = "packages/x/b.ts",
    c = "packages/x/c.ts";
  const { summary } = scan({
    [a]: `import './b'; import './b.ts';`,
    [b]: `export * from './a'; import('./c')`,
    [c]: `import './a';`,
  });
  assert.deepEqual(summary.valueCycles, [[a, b, c]]);
  assert.deepEqual(summary.singlePairCuts, [[{ from: a, to: b }]]);
  const { summary: two } = scan({
    [a]: `import './b'; import './c';`,
    [b]: `import './a'`,
    [c]: `import './a'`,
  });
  assert.deepEqual(two.singlePairCuts, [[]]);
});

test("identifies direct writes by declaration, including mapped types, not by spelling", () => {
  const { writes } = scan({
    "packages/pap-agent/src/run-types.ts": `export type Run={asking?:string;calls:number};`,
    "packages/pap-agent/src/runtime.ts": `export type {Run} from './run-types';`,
    "packages/pap-agent/src/example.ts": `import type {Run as Stored} from './runtime';
    function f(r:Pick<Stored,'asking'|'calls'>,other:{asking:string}){
      const alias=r;
      alias.asking ??= 'value';
      if (r.asking === 'value') delete r.asking;
      r.calls++; ++alias.calls; other.asking='different';
      r['asking']='out of scope';
    }`,
  });
  assert.deepEqual(
    writes.map((w) => [w.property, w.operator, w.line]),
    [
      ["Run.asking", "??=", 4],
      ["Run.asking", "delete", 5],
      ["Run.calls", "++", 6],
      ["Run.calls", "++", 6],
    ],
  );
});

test("never runs source, and refuses missing local dependencies", () => {
  assert.equal(
    scan({
      "packages/x/index.ts": `throw Error('not executed'); import 'node:fs';`,
    }).summary.valuePairs,
    0,
  );
  assert.throws(
    () => scan({ "packages/x/index.ts": `import './missing'` }),
    /Unresolved source/,
  );
  assert.throws(
    () => scan({ "packages/x/index.ts": `import '@poppy-lab/unknown'` }),
    /Unknown package export/,
  );
  assert.throws(
    () => scan({ "packages/x/index.ts": `import(name)` }),
    /Nonliteral dynamic import/,
  );
});
