import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const { outputText } = ts.transpileModule(read("../src/lib/masters-walkover-requests.ts"), { compilerOptions: { module: ts.ModuleKind.CommonJS } });
const exports = {};
runInNewContext(outputText, { exports, require: () => ({ NextResponse: { json: (data, options) => ({ data, status: options.status }) } }) });
const match = "11111111-1111-4111-8111-111111111111";

test("submitting a request only writes to the review workflow and uses the server-verified participant", async () => {
  const client = { rpc: async (name, args) => {
    assert.equal(name, "submit_masters_walkover_request");
    assert.equal(args.p_player_id, "verified");
    assert.equal(args.p_kind, "claim");
    return { data: "request-1" };
  } };
  const result = await exports.submitWalkoverRequest(client, "verified", match, { kind: "claim", note: "We had arranged Monday at 7pm.", playerId: "other", winnerId: "other" });
  assert.equal(result.status, 201);
});

test("rejects missing evidence and reports an existing pending request", async () => {
  const client = { rpc: async () => ({ error: { code: "23505" } }) };
  const invalid = await exports.submitWalkoverRequest(client, "verified", match, { kind: "concede", note: "No" });
  assert.equal(invalid.status, 400);
  const duplicate = await exports.submitWalkoverRequest(client, "verified", match, { kind: "concede", note: "I cannot attend the match." });
  assert.equal(duplicate.status, 409);
  assert.match(duplicate.data.error, /already have a request/);
});

test("players cannot award results through the database request function", () => {
  const sql = read("../supabase/migrations/20261214_masters_walkover_requests.sql");
  const submit = sql.slice(sql.indexOf("create or replace function public.submit_masters"), sql.indexOf("create or replace function public.close_masters"));
  assert.match(submit, /revoke all.*from public,anon,authenticated/i);
  assert.doesNotMatch(submit, /update public\.matches|award_masters_walkover\(/i);
  assert.match(sql, /review or decline the walkover request before voiding/i);
});
