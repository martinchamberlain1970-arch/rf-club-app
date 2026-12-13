import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/fixture-digest-status.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022,
} });
const { fixtureDigestEmail, fixtureDigestStatus } = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);
const status = (input = {}) => fixtureDigestStatus({
  hasPendingResult: false, hasPendingReschedule: false,
  scheduledFor: "2026-12-14", weekStart: "2026-12-14", windowEnd: "2026-12-21",
  originalDeadline: new Date("2026-12-13T22:30Z"), finalDeadline: new Date("2026-12-27T22:30Z"),
  now: new Date("2026-12-14T09:00Z"), ...input,
});

test("a rescheduled fixture in this week is listed once, under this week", () => {
  assert.equal(status(), "scheduled");
});

test("expired fixtures awaiting a decision are protected from a void warning", () => {
  const expired = { finalDeadline: new Date("2026-12-13T22:30Z") };
  assert.equal(status(expired), "deadline_passed");
  assert.equal(status({ ...expired, hasPendingResult: true }), "result_review");
  assert.equal(status({ ...expired, hasPendingReschedule: true }), "reschedule_review");
});

test("older unplayed games with time left remain outstanding; future games are omitted", () => {
  assert.equal(status({ scheduledFor: "2026-12-07" }), "outstanding");
  assert.equal(status({ scheduledFor: "2026-12-21", originalDeadline: new Date("2026-12-27T22:30Z") }), null);
});

test("saved fixture contact wins over the sign-in and signup emails in every digest", () => {
  const input = { savedContacts: [null, "  fixtures@example.com "], signupContacts: ["signup@example.com"], linkedEmail: "admin@example.com" };
  for (const sunday of [true, false]) {
    assert.equal(fixtureDigestEmail({ ...input, sunday }), "fixtures@example.com");
  }
});

test("without a saved address, each digest keeps its existing fallback", () => {
  const input = { savedContacts: [" "], signupContacts: ["signup@example.com"], linkedEmail: "linked@example.com" };
  assert.equal(fixtureDigestEmail({ ...input, sunday: true }), "linked@example.com");
  assert.equal(fixtureDigestEmail({ ...input, sunday: false }), "signup@example.com");
  assert.equal(fixtureDigestEmail({ savedContacts: [], signupContacts: [], sunday: true }), null);
});
