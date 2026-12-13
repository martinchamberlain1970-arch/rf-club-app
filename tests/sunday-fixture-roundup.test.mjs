import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const load = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const { outputText } = ts.transpileModule(load("../src/lib/sunday-fixture-roundup.ts"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { sundayFixtureStatus: classify, sundayRescheduleInstructions } = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);
const today = "2026-12-20";
const todayDeadline = new Date(`${today}T22:30:00Z`);
const nextDeadline = new Date("2026-12-27T22:30:00Z");
const base = {
  today, now: new Date(`${today}T08:15:00Z`), opensOn: "2026-12-07",
  normalDeadline: nextDeadline, finalDeadline: nextDeadline, finalDate: "2026-12-27",
  pendingResult: false, pendingReschedule: false, approvedReschedule: false, rescheduleWeeks: ["2026-12-21"],
};
const status = (input = {}) => classify({ ...base, ...input });

test("one upcoming playable fixture can be rescheduled; future, closed-option and already moved fixtures are distinguished", () => {
  assert.equal(status(), "reschedule");
  assert.equal(status({ opensOn: "2026-12-21" }), null);
  assert.equal(status({ approvedReschedule: true }), "play");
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

test("an early week expiring on send day has its own label and actual London cut-off", () => {
  const options = [
    { week: "2026-12-14", closesAt: todayDeadline, earlier: true },
    { week: "2026-12-28", closesAt: new Date("2027-01-03T22:30:00Z"), earlier: false },
  ];
  const text = sundayRescheduleInstructions(options, base.now);
  assert.match(text, /Play early today only — cut-off 10:30pm UK time \(week beginning Mon,? 14 Dec\)/);
  assert.match(text, /remaining weeks for an exceptional reason: Mon,? 28 Dec\./);
  assert.doesNotMatch(sundayRescheduleInstructions(options, todayDeadline), /today only|14 Dec/);
  assert.match(sundayRescheduleInstructions([
    { week: "2027-06-07", closesAt: new Date("2027-06-13T21:30:00Z"), earlier: true },
  ], new Date("2027-06-13T08:15:00Z")), /cut-off 10:30pm UK time/);
});

test("the roundup and individual reminders share a Sunday-morning start but run separately", () => {
  const { crons } = JSON.parse(load("../vercel.json"));
  const digest = crons.find(({ path }) => path === "/api/cron/fixture-digests?mode=sunday");
  const individual = crons.find(({ path }) => path === "/api/cron/fixture-reminders?mode=sunday");
  assert.equal(digest.schedule, "15 8 * * 0");
  assert.equal(digest.schedule, individual.schedule);
  assert.ok(crons.some(({ path, schedule }) => path === "/api/cron/fixture-digests" && schedule === "0 9 * * 1"));
});
