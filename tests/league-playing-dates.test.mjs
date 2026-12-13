import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

function load(path, imports = {}) {
  const text = readFileSync(new URL(path, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(text, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  } });
  const exports = {};
  runInNewContext(outputText, { exports, require: (name) => imports[name] });
  return exports;
}

const { getLeagueFixturePlayingDates, buildLeagueFixtureAnchorMap, getAvailableFixtureRescheduleWeeks, getLeagueFixtureDeadline, getLeagueFixtureFinalDeadline, getLeagueFixtureDeadlineOnDate, getLeagueFixturePlayingCutoff, canMoveFixtureWithPlayingException } = load("../src/lib/league-deadline.ts", {
  "@/lib/legion-masters": load("../src/lib/legion-masters.ts"),
});
const pool = "Greenhithe Legion Masters Pool 2026";
const { parsePlayingExceptionDate } = load("../src/lib/playing-exception-date.ts");

test("playing exceptions accept typed UK dates and reject impossible dates", () => {
  assert.equal(parsePlayingExceptionDate("20/12/2026"), "2026-12-20");
  assert.equal(parsePlayingExceptionDate("8/1/2027"), "2027-01-08");
  assert.equal(parsePlayingExceptionDate("2026-12-20"), "2026-12-20");
  assert.equal(parsePlayingExceptionDate("31/11/2026"), null);
});

test("a later admin move needs an unexpired exception covering its game week", () => {
  const now = new Date("2026-12-13T21:30:00Z");
  assert.equal(canMoveFixtureWithPlayingException("2026-10-19", "2026-12-14", pool, "2026-12-20", now), true);
  assert.equal(canMoveFixtureWithPlayingException("2026-10-19", "2026-12-21", pool, "2026-12-20", now), false);
  assert.equal(canMoveFixtureWithPlayingException("2026-10-19", "2026-12-14", pool, "2026-11-29", now), false);
  assert.equal(canMoveFixtureWithPlayingException("2026-10-19", "2026-12-14", pool, null, now), false);
});

test("four playing weeks are tied to the first approved move's original week", () => {
  const anchor = buildLeagueFixtureAnchorMap([
    { match_id: "fixture", original_scheduled_for: "2026-11-30", created_at: "2026-11-24" },
    { match_id: "fixture", original_scheduled_for: "2026-11-23", created_at: "2026-11-20" },
  ]).get("fixture");
  const dates = getLeagueFixturePlayingDates(anchor, pool);
  assert.deepEqual(Array.from(dates.weeks, ({ from, to }) => [from, to]), [
    ["2026-11-16", "2026-11-22"], ["2026-11-23", "2026-11-29"],
    ["2026-11-30", "2026-12-06"], ["2026-12-07", "2026-12-13"],
  ]);
  assert.equal(dates.closesAt, "2026-12-13T22:30:00.000Z");
});

test("an approved exception changes the final deadline, not the four standard weeks", () => {
  const dates = getLeagueFixturePlayingDates("2026-12-21", pool, "2027-01-17");
  assert.equal(dates.weeks[3].to, "2027-01-10");
  assert.equal(dates.playClosesAt, "2027-01-17T18:00:00.000Z");
  assert.equal(dates.closesAt, "2027-01-17T22:30:00.000Z");
  assert.equal(getLeagueFixturePlayingDates(null, pool, "2027-01-17"), null);
});

test("Masters Sunday play ends at 6pm, but results and requests are accepted until 10:30pm", () => {
  const snooker = "Greenhithe Legion Masters Snooker 2026";
  assert.equal(getLeagueFixtureDeadline("2026-12-07", snooker).toISOString(), "2026-12-13T22:30:00.000Z");
  const deadline = getLeagueFixtureDeadline("2026-12-14", pool);
  assert.equal(deadline.toISOString(), "2026-12-20T22:30:00.000Z");
  assert.equal(getLeagueFixturePlayingCutoff(deadline, pool).toISOString(), "2026-12-20T18:00:00.000Z");
  assert.equal(getLeagueFixtureFinalDeadline("2026-11-30", snooker).toISOString(), "2026-12-20T22:30:00.000Z");
  assert.equal(getLeagueFixtureDeadlineOnDate("2026-12-21", pool).toISOString(), "2026-12-21T22:30:00.000Z");
  assert.equal(getLeagueFixtureDeadline("2026-12-14", "Other club league").toISOString(), "2026-12-20T21:00:00.000Z");
  const summer = getLeagueFixtureFinalDeadline("2027-03-08", pool);
  assert.equal(summer.toISOString(), "2027-03-28T21:30:00.000Z");
  assert.equal(getLeagueFixturePlayingCutoff(summer, pool).toISOString(), "2027-03-28T17:00:00.000Z");
});

test("repeat reschedules can only move later within the original four weeks", () => {
  const weeks = (original, approved, now) => Array.from(getAvailableFixtureRescheduleWeeks(original, approved, pool, new Date(now)));
  const today = "2026-12-13T10:00:00Z";
  assert.deepEqual(weeks("2026-11-23", "2026-12-07", today), []);
  assert.deepEqual(weeks("2026-12-14", "2026-12-21", today), ["2026-12-28"]);
  assert.deepEqual(weeks("2026-12-14", "2026-12-07", today), ["2026-12-14", "2026-12-21", "2026-12-28"]);
  assert.deepEqual(weeks("2026-12-14", null, "2026-12-13T22:30:00Z"), ["2026-12-21", "2026-12-28"]);
  assert.deepEqual(weeks("2026-12-14", null, "2026-12-13T19:00:00Z"), ["2026-12-21", "2026-12-28"]);
  assert.deepEqual(weeks("2026-12-14", "2026-12-21", "2027-01-03T18:00:00Z"), []);
});
