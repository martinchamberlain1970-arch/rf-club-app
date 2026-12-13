import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

async function loadModule(name) {
  const source = readFileSync(new URL(`../src/lib/${name}.ts`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022,
  } });
  return import(`data:text/javascript,${encodeURIComponent(outputText)}`);
}

const { fixtureEmailUrl, fixtureSignInUrl, myFixturesUrl } = await loadModule("fixture-email-links");
const { isSundayLastChance } = await loadModule("fixture-last-chance");

test("registered players get match links and a Club My Fixtures sign-in fallback", () => {
  const token = "11111111-1111-1111-1111-111111111111";
  assert.equal(fixtureEmailUrl("match-1", true, token), "https://rf-club-app.vercel.app/matches/match-1");
  assert.equal(new URL(fixtureSignInUrl).searchParams.get("next"), new URL(myFixturesUrl).pathname);
  assert.equal(fixtureEmailUrl("match-1", false, token), `https://rf-club-app.vercel.app/entrant/${token}#fixture-match-1`);
  assert.equal(fixtureEmailUrl("match-1", false, "bad-token"), "https://rf-club-app.vercel.app/matches/match-1");
});

test("last chance is the effective deadline's Sunday, before it expires, in UK time", () => {
  const due = (now, deadline) => isSundayLastChance(new Date(now), new Date(deadline));
  assert.equal(due("2026-12-13T08:15Z", "2026-12-13T22:30Z"), true);
  assert.equal(due("2026-12-13T08:15Z", "2026-12-20T22:30Z"), false);
  assert.equal(due("2026-12-13T08:15Z", "2026-12-14T22:30Z"), false);
  assert.equal(due("2026-12-13T22:30Z", "2026-12-13T22:30Z"), false);
  assert.equal(due("2027-06-12T23:15Z", "2027-06-13T21:30Z"), true);
});
