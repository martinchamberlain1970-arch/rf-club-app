import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/outstanding-fixture-weeks.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const { outstandingFixtureWeekBounds: weekBounds, outstandingFixtureWeekBucket: bucket } = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);

test("previous, current, next and later weeks are separate on Sunday", () => {
  const bounds = weekBounds(new Date("2026-12-13T12:00:00Z"));
  assert.deepEqual(bounds, { current: "2026-12-07", next: "2026-12-14", afterNext: "2026-12-21" });
  assert.equal(bucket("2026-12-06", null, bounds), "previous");
  assert.equal(bucket("2026-12-13", null, bounds), "current");
  assert.equal(bucket("2026-12-14", null, bounds), "next");
  assert.equal(bucket("2026-12-21", null, bounds), "later");
});

test("an approved move counts in its new week instead of the original one", () => {
  const bounds = weekBounds(new Date("2026-12-13T12:00:00Z"));
  assert.equal(bucket("2026-12-07", "2026-12-14", bounds), "next");
  assert.equal(bucket("2026-12-07", undefined, bounds), "current");
});

test("the week changes at midnight in London, including during BST", () => {
  const bounds = weekBounds(new Date("2026-07-12T23:30:00Z"));
  assert.equal(bounds.current, "2026-07-13");
  assert.equal(bounds.next, "2026-07-20");
});
