import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/masters-walkover-email.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });

function setup({ missing = false, fail = false, status = "complete" } = {}) {
  const sends = [];
  const audits = [];
  const exports = {};
  const imports = {
    "@/lib/competition-welcome": { getWelcomeCandidate: async (_client, entry, options) => {
      assert.equal(options.allowRequesterFallback, false);
      return { playerName: entry, firstName: entry, email: missing && entry === "Bob" ? null : `${entry}@example.test`, competitionName: "Masters" };
    } },
    "@/lib/email-template": { brandedEmail: () => "<p>Walkover</p>", escapeEmailHtml: (value) => value },
    "@/lib/fixture-email-links": { fixtureEmailUrl: (_id, _linked, token) => `https://example.test/${token || "fixture"}` },
    "@/lib/mailer": { sendEmail: async (input) => {
      sends.push(input);
      if (fail && input.to === "alice@example.test") throw new Error("Provider rejected Alice");
      return { messageId: "123", provider: "Resend" };
    } },
  };
  runInNewContext(outputText, { exports, require: (name) => imports[name], crypto: { randomUUID } });
  const fixtures = { data: { competition_id: "league", status, winner_player_id: "one", player1_id: "one", player2_id: "two" } };
  const players = { data: [{ id: "Alice", player_id: "one", fixture_access_token: "alice-link" }, { id: "Bob", player_id: "two", fixture_access_token: "bob-link" }] };
  const client = { from(table) {
    const query = { select: () => query, eq: () => query, maybeSingle: async () => fixtures, in: async () => players, insert: async (row) => { audits.push(row); } };
    assert.ok(["matches", "competition_entries", "audit_logs"].includes(table));
    return query;
  } };
  return { sends, audits, notify: (awarded, retry) => exports.sendMastersWalkoverEmails(client, { matchId: "fixture", winnerId: "one", awarded, actorId: "admin", actorEmail: "admin@example.test", retry }) };
}

test("Pool sends separate 3–0 notices through the system sender and uses each player's own link", async () => {
  const { sends, audits, notify } = setup();
  assert.equal((await notify(3)).accepted, 2);
  assert.ok(sends.every((message) => message.fromAddress === undefined && message.replyTo === null));
  assert.match(sends[0].text, /3–0.*walkover/);
  assert.match(sends[0].text, /three racks and the opponent with none/);
  assert.match(sends[0].text, /one point in the table and towards rack difference/);
  assert.doesNotMatch(sends[0].text, /league points/);
  assert.match(sends[0].text, /neither player’s Elo changes/);
  assert.match(sends[0].text, /alice-link/);
  assert.doesNotMatch(sends[0].text, /bob-link/);
  assert.match(sends[1].text, /Your opponent, Alice/);
  assert.equal(audits.filter((row) => row.action === "masters_walkover_email_accepted").length, 2);
});

test("Snooker confirms 1–0 and zero league points, and tries both recipients even if one fails", async () => {
  const { sends, notify } = setup({ fail: true });
  const result = await notify(1);
  assert.equal(result.accepted, 1);
  assert.equal(result.failed, 1);
  assert.equal(sends.length, 2);
  assert.match(sends[1].text, /1–0.*walkover/);
  assert.match(sends[1].text, /Neither player receives any league points/);
});

test("a missing player address is reported without skipping the other player's email", async () => {
  const { sends, notify } = setup({ missing: true });
  assert.equal((await notify(3)).noEmail, 1);
  assert.equal(sends.length, 1);
});

test("a walkover that is not recorded cannot send notifications", async () => {
  const { sends, notify } = setup({ status: "pending" });
  await assert.rejects(notify(3), /could not be verified/);
  assert.equal(sends.length, 0);
});

test("a retry targets only the selected fixture participant and uses a stable Resend key", async () => {
  const { sends, notify } = setup();
  const retry = { awardId: "award", playerIds: ["two", "outsider"] };
  assert.equal((await notify(3, retry)).accepted, 1);
  assert.equal((await notify(3, retry)).accepted, 1);
  assert.deepEqual(sends.map(({ to, idempotencyKey }) => [to, idempotencyKey]), [
    ["bob@example.test", "masters-walkover/fixture/retry-award/two"],
    ["bob@example.test", "masters-walkover/fixture/retry-award/two"],
  ]);
});

test("a scoring correction is distinct from the first notice and identifies the unchanged result", async () => {
  const { sends, audits, notify } = setup();
  const retry = { awardId: "award", playerIds: ["one", "two"], correctRackScoring: true };
  assert.equal((await notify(3, retry)).accepted, 2);
  assert.ok(sends.every(({ subject, text, idempotencyKey }) => subject.startsWith("Correction:") &&
    text.includes("The 3–0 result has not changed.") && idempotencyKey.includes("rack-scoring-correction-award")));
  assert.ok(audits.every((row) => row.meta.template_version === "rack-scoring-v2" && row.meta.correction));
});
