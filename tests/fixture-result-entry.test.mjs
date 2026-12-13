import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const { outputText } = ts.transpileModule(read("../src/lib/fixture-result-entry.ts"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { fixtureResultEntryState } = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);
const window = { opensAt: new Date("2026-12-07T13:00Z"), dueAt: new Date("2026-12-13T22:30Z") };
const late = new Date("2026-12-14T09:00Z");
const state = (overrides = {}) => fixtureResultEntryState({
  window, now: late, status: "pending", archived: false, oneDay: false, earlyPlayException: false, ...overrides,
});

test("unresolved weekly fixtures still accept scores after the deadline", () => {
  assert.equal(state(), "overdue");
  assert.equal(state({ status: "in_progress" }), "overdue");
  assert.equal(state({ now: window.dueAt }), "open");
});

test("voided, completed, archived and bye fixtures cannot accept scores", () => {
  assert.equal(state({ status: "complete" }), "closed");
  assert.equal(state({ status: "bye" }), "closed");
  assert.equal(state({ archived: true }), "closed");
});

test("early-play and one-day competition rules are unchanged", () => {
  const now = new Date("2026-12-06T18:00Z");
  assert.equal(state({ now }), "too_early");
  assert.equal(state({ now, earlyPlayException: true }), "open");
  assert.equal(state({ oneDay: true }), "closed");
});

test("the deadline job records cases without closing fixtures or sending void notices", () => {
  const route = read("../src/app/api/cron/auto-void-league-fixtures/route.ts");
  assert.match(route, /action: "fixture_deadline_review_opened"/);
  assert.doesNotMatch(route, /voidDeadlineFixture|status:\s*"complete"|fixture_deadline_outcome_email/);
});
