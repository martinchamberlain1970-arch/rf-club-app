import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const { outputText } = ts.transpileModule(read("../src/lib/league-fixture-scoring.ts"), { compilerOptions: { module: ts.ModuleKind.ESNext } });
const { leagueFixtureScoring: score } = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);
const match = { player1_id: "one", player2_id: "two", winner_player_id: "one" };
const walkover = (count, winner) => Array.from({ length: count }, () => ({ winner_player_id: winner, masters_walkover_award: true }));

test("a Pool walkover scores 3–0, awards 3 league points and counts all 3 racks towards rack difference", () => {
  assert.deepEqual(score(match, walkover(3, "one"), false), {
    walkover: true, one: { score: 3, leaguePoints: 3, tieBreak: 3 }, two: { score: 0, leaguePoints: 0, tieBreak: 0 },
  });
  const away = score({ ...match, winner_player_id: "two" }, walkover(3, "two"), false);
  assert.equal(away.two.tieBreak - away.one.tieBreak, 3);
  assert.equal(away.one.tieBreak - away.two.tieBreak, -3);
});

test("a Snooker walkover scores 1–0 for either side with no league or frame points", () => {
  assert.deepEqual(score({ ...match, winner_player_id: "two" }, walkover(1, "two"), true), {
    walkover: true, one: { score: 0, leaguePoints: 0, tieBreak: 0 }, two: { score: 1, leaguePoints: 0, tieBreak: 0 },
  });
});

test("ordinary results and historic awards keep their existing scoring", () => {
  const prior = Array.from({ length: 5 }, () => ({ winner_player_id: "one", is_walkover_award: true }));
  assert.deepEqual(score(match, prior, false).one, { score: 5, leaguePoints: 5, tieBreak: 5 });
  assert.deepEqual(score(match, [{ winner_player_id: "one", team1_points: 62, team2_points: 51 }], true).one, { score: 62, leaguePoints: 1, tieBreak: 62 });
  assert.equal(score({ ...match, winner_player_id: null }, [], false).one.leaguePoints, 0);
});

test("the migration defines a service-only operation and never invokes it", () => {
  const sql = read("../supabase/migrations/20261213_masters_walkover.sql");
  assert.match(sql, /revoke all on function public\.award_masters_walkover\(uuid,uuid,uuid\) from public, anon, authenticated/i);
  assert.match(sql, /grant execute on function public\.award_masters_walkover\(uuid,uuid,uuid\) to service_role/i);
  assert.doesNotMatch(sql, /\b(?:select|call)\s+public\.award_masters_walkover/i);
});
