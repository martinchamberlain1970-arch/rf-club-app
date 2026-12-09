import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

function loadTs(path, imports = {}) {
  const source = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  runInNewContext(source, {
    exports,
    require: (name) => { assert.ok(name in imports, name); return imports[name]; },
    process: { env: { NEXT_PUBLIC_SUPABASE_URL: "mock", SUPABASE_SERVICE_ROLE_KEY: "mock" } },
    Response,
  });
  return exports;
}

const helpers = loadTs("../src/lib/external-knockout-booking.ts");

test("knockout booking length defaults follow the format", () => {
  assert.equal(helpers.externalKnockoutDefaultMinutes("singles"), 60);
  assert.equal(helpers.externalKnockoutDefaultMinutes("doubles"), 120);
  assert.equal(helpers.externalKnockoutDefaultMinutes("team"), 240);
});
const startsAt = new Date(Date.now() + 3 * 86400_000);
startsAt.setUTCHours(19, 0, 0, 0);
const endsAt = new Date(startsAt.getTime() + 120 * 60_000);
const requestBody = {
  action: "book", tableId: "pool-table", purpose: "external_knockout",
  externalLeague: "gravesham", externalFormat: "singles", externalOpponent: "Visiting player",
  startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString(),
};

async function submit(overrides = {}, { role = "user", sport = "pool", blocked = false, captain = false, existing = null, hourTables = [], hourBookings = [] } = {}) {
  let saved;
  const status = (data) => ({ data, error: null });
  const client = {
    auth: { getUser: async () => status({ user: { id: "user", email: "player@example.test" } }) },
    rpc: async (name, args) => { assert.equal(name, "replace_standard_table_booking_hours"); saved = args; return status(null); },
    from(table) {
      let operation = "read";
      const result = () => {
        if (overrides.action === "set_weekly_availability" || overrides.action === "set_temporary_availability") {
          if (table === "cue_tables") return status(hourTables);
          if (table === "table_reservations") return status(hourBookings);
          if (table === "table_booking_hour_overrides") return status([]);
        }
        if (table === "table_reservations") {
          if (operation !== "read") return status({ id: "booking" });
          if (existing) return status(existing);
          return { ...status(null), count: 0 };
        }
        return status({
          app_users: { role, linked_player_id: "player" },
          cue_tables: { sport_type: sport, is_active: true, name: "Test table" },
          players: { id: "player" },
          competition_entries: overrides.purpose === "fixture"
            ? [{ player_id: "player", competitions: { sport_type: "pool_8_ball" } }, { player_id: "opponent" }]
            : [],
          competitions: { sport_type: "pool_8_ball" },
          table_booking_access: captain ? [{ access_role: "captain", sport_type: "pool" }] : [],
          table_booking_hours: { opens_at: "13:00", closes_at: "23:00" },
          table_booking_blocks: blocked ? { title: "Home league match" } : null,
        }[table] ?? null);
      };
      const query = new Proxy({}, { get: (_target, key) => {
        if (key === "then") return (resolve) => resolve(table === "app_users" ? status([]) : result());
        if (key === "single" || key === "maybeSingle") return async () => result();
        return (value) => {
          if (key === "insert" || key === "update" || key === "upsert") {
            operation = key;
            if (table === "table_reservations") saved = value;
            if (key === "upsert" && table === "table_booking_hour_overrides") saved = value;
          }
          return query;
        };
      } });
      return query;
    },
  };
  const { POST } = loadTs("../src/app/api/table-bookings/route.ts", {
    "next/server": { NextResponse: Response },
    "@supabase/supabase-js": { createClient: () => client },
    "@/lib/push-server": { sendPushToUserIds: async () => {} },
    "@/lib/table-booking-email": { sendCompetitionBookingEmails: async () => {} },
    "@/lib/external-knockout-booking": helpers,
  });
  const response = await POST(new Request("https://example.test", {
    method: "POST", headers: { Authorization: "Bearer mock" },
    body: JSON.stringify({ ...requestBody, ...overrides }),
  }));
  return { code: response.status, body: await response.json(), saved };
}

test("linked players can request either external league without Masters or captain access", async () => {
  for (const externalLeague of ["gravesham", "dartford"]) {
    const result = await submit({ externalLeague });
    assert.equal(result.code, 200);
    assert.equal(result.saved.status, "pending");
    assert.equal(result.saved.competition_id, null);
    assert.equal(result.saved.participant_two, "Visiting player");
    assert.equal(helpers.readExternalKnockout(result.saved).league, externalLeague);
  }
});

test("external requests remain pending even for a Super User; only management may approve", async () => {
  const { saved } = await submit({}, { role: "owner" });
  assert.equal(saved.status, "pending");
  const approve = { action: "approve", reservationId: "booking" };
  assert.equal((await submit(approve, { existing: saved })).code, 403);
  const result = await submit(approve, { role: "owner", existing: saved });
  assert.equal(result.code, 200);
  assert.equal(result.saved.status, "booked");
});

test("validates the table, team permission, opponent and conflicts", async () => {
  assert.equal((await submit({}, { sport: "snooker" })).code, 400);
  assert.equal((await submit({ externalFormat: "team" })).code, 403);
  assert.equal((await submit({ externalFormat: "team" }, { captain: true })).code, 200);
  assert.equal((await submit({ externalOpponent: "" })).code, 400);
  assert.equal((await submit({ externalLeague: "constructor" })).code, 400);
  assert.equal((await submit({}, { blocked: true })).code, 409);
});

test("an external request cannot be converted to an auto-confirming Masters booking by editing", async () => {
  const { saved } = await submit({ externalFormat: "doubles" });
  const existing = { ...saved, id: "booking" };
  assert.equal((await submit({ action: "edit", reservationId: "booking", purpose: "fixture" }, { existing })).code, 400);
  const edit = await submit({ action: "edit", reservationId: "booking", externalFormat: "doubles" }, { role: "owner", existing: { ...existing, status: "booked" } });
  assert.equal(edit.saved.status, "pending");
});

test("Masters fixtures retain automatic confirmation", async () => {
  const result = await submit({
    purpose: "fixture", endsAt: new Date(startsAt.getTime() + 30 * 60_000).toISOString(),
    competitionId: "masters", participantOnePlayerId: "player", participantTwoPlayerId: "opponent",
  });
  assert.equal(result.code, 200);
  assert.equal(result.body.autoApproved, true);
  assert.equal(result.saved.status, "booked");
});

const hourTables = [
  { id: "pool", sport_type: "pool", location_id: "club", name: "Pool Table" },
  { id: "snooker", sport_type: "snooker", location_id: "club", name: "Snooker Table" },
];
const hours = Array.from({ length: 7 }, (_, weekday) => ({ weekday, isClosed: false, opensAt: "13:00", closesAt: "18:00" }));

test("standard hours can target Snooker alone or both tables in one database call", async () => {
  const action = "set_weekly_availability";
  const single = await submit({ action, tableId: "snooker", hours }, { role: "owner", hourTables: [hourTables[1]] });
  assert.equal(single.code, 200);
  assert.deepEqual(Array.from(single.saved.p_table_ids), ["snooker"]);
  const both = await submit({ action, tableId: "both", hours }, { role: "owner", hourTables });
  assert.equal(both.code, 200);
  assert.deepEqual(Array.from(both.saved.p_table_ids), ["pool", "snooker"]);
  const clash = await submit({ action, tableId: "both", hours }, {
    role: "owner", hourTables, hourBookings: [{ table_id: "snooker", starts_at: requestBody.startsAt, ends_at: requestBody.endsAt }],
  });
  assert.equal(clash.code, 409);
  assert.equal(clash.saved, undefined);
});

test("dated hours apply one complete schedule per table in a single upsert", async () => {
  const result = await submit({
    action: "set_temporary_availability", tableId: "both", startsOn: "2026-12-24", endsOn: "2026-12-26", hours,
  }, { role: "owner", hourTables });
  assert.equal(result.code, 200);
  assert.equal(result.saved.length, 14);
  assert.equal(result.saved.filter((row) => row.table_id === "snooker").length, 7);
});
