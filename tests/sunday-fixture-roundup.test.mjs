import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const load = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const { outputText } = ts.transpileModule(load("../src/lib/sunday-fixture-roundup.ts"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { sundayFixtureStatus: classify, sundayRescheduleWeeks } = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);
const today = "2026-12-20";
const todayDeadline = new Date(`${today}T22:30:00Z`);
const nextDeadline = new Date("2026-12-27T22:30:00Z");
const base = {
  today, now: new Date(`${today}T08:15:00Z`), originalWeek: "2026-12-07", approvedWeek: null,
  normalDeadline: nextDeadline, finalDeadline: nextDeadline, finalDate: "2026-12-27",
  pendingResult: false, pendingReschedule: false, rescheduleWeeks: ["2026-12-21"],
};
const status = (input = {}) => classify({ ...base, ...input });

test("playable fixtures can be rescheduled when the original window has an available week", () => {
  assert.equal(status(), "reschedule");
  assert.equal(status({ originalWeek: "2026-12-21" }), null);
  assert.equal(status({ rescheduleWeeks: [] }), "play");
});

test("due today, expired and approved extensions get separate treatment", () => {
  assert.equal(status({ finalDeadline: todayDeadline, normalDeadline: todayDeadline, finalDate: today }), "due_today");
  const past = new Date("2026-12-13T22:30:00Z");
  assert.equal(status({ finalDeadline: past, normalDeadline: past, finalDate: "2026-12-13" }), "expired");
  assert.equal(status({ normalDeadline: past }), "exception");
  assert.equal(status({ finalDeadline: base.now, finalDate: today }), "expired");
});

test("pending scores and reschedules remain in review even after the deadline", () => {
  const expired = { finalDeadline: new Date("2026-12-13T22:30:00Z"), finalDate: "2026-12-13" };
  assert.equal(status({ ...expired, pendingResult: true }), "review");
  assert.equal(status({ ...expired, pendingReschedule: true }), "review");
});

test("the roundup never promotes early play, even if the app offers an earlier week", () => {
  assert.equal(status({ originalWeek: "2026-12-21", rescheduleWeeks: ["2026-12-14"] }), null);
  assert.equal(status({ originalWeek: "2026-12-21", pendingReschedule: true }), null);
  assert.equal(status({ originalWeek: "2026-12-21", approvedWeek: "2026-12-14" }), "reschedule");
  assert.deepEqual(sundayRescheduleWeeks(["2026-12-14", "2026-12-28", "2027-01-04"], "2026-12-21"), ["2026-12-28", "2027-01-04"]);
});

test("the fixture is due today, not overdue, between the play cut-off and the app deadline", () => {
  assert.equal(status({ now: new Date(`${today}T19:00:00Z`), finalDeadline: todayDeadline, normalDeadline: todayDeadline, finalDate: today }), "due_today");
});

test("the roundup and individual reminders share a Sunday-morning start but run separately", () => {
  const { crons } = JSON.parse(load("../vercel.json"));
  const digest = crons.find(({ path }) => path === "/api/cron/fixture-digests?mode=sunday");
  const individual = crons.find(({ path }) => path === "/api/cron/fixture-reminders?mode=sunday");
  assert.equal(digest.schedule, "15 8 * * 0");
  assert.equal(digest.schedule, individual.schedule);
  assert.ok(crons.some(({ path, schedule }) => path === "/api/cron/fixture-digests" && schedule === "0 9 * * 1"));
});
