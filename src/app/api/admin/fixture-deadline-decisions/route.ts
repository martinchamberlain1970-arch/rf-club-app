import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { voidDeadlineFixture } from "@/lib/fixture-deadline-award";
import { buildLeagueFixtureAnchorMap, buildLeagueFixtureDeadlineExceptionMap, getLeagueFixtureWalkoverReviewUntil } from "@/lib/league-deadline";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const superAdminEmail = (process.env.SUPER_ADMIN_EMAIL ?? process.env.NEXT_PUBLIC_SUPER_ADMIN_EMAIL ?? "").trim().toLowerCase();

async function authorizeManager(request: NextRequest) {
  if (!supabaseUrl || !serviceRoleKey) return { error: "Server is not configured.", status: 500 } as const;
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return { error: "Unauthorized.", status: 401 } as const;
  const client = createClient(supabaseUrl, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const userResult = await client.auth.getUser(token);
  const user = userResult.data.user;
  if (!user) return { error: "Unauthorized.", status: 401 } as const;
  const appUserResult = await client.from("app_users").select("role").eq("id", user.id).maybeSingle();
  const role = String(appUserResult.data?.role ?? "");
  if (!["owner", "admin"].includes(role) && !(superAdminEmail && user.email?.toLowerCase() === superAdminEmail)) return { error: "Club Manager access required.", status: 403 } as const;
  return { client, user, role: role || "owner" } as const;
}

export async function GET(request: NextRequest) {
  const auth = await authorizeManager(request);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const competitionsResult = await auth.client.from("competitions").select("id,name").eq("competition_format", "league").neq("league_schedule_mode", "one_day").eq("is_archived", false).eq("is_completed", false);
  if (competitionsResult.error) return NextResponse.json({ error: competitionsResult.error.message }, { status: 400 });
  const competitions = new Map((competitionsResult.data ?? []).map((row) => [row.id as string, row.name as string]));
  if (!competitions.size) return NextResponse.json({ fixtures: [] });
  const matchesResult = await auth.client.from("matches").select("id,competition_id,scheduled_for,player1_id,player2_id").in("competition_id", [...competitions.keys()]).eq("is_archived", false).in("status", ["pending", "in_progress"]);
  if (matchesResult.error) return NextResponse.json({ error: matchesResult.error.message }, { status: 400 });
  const allMatchIds = (matchesResult.data ?? []).map((match) => match.id);
  const [rescheduleAnchorsResult, exceptionResult] = allMatchIds.length ? await Promise.all([
    auth.client.from("league_reschedule_requests").select("match_id,original_scheduled_for,created_at").in("match_id", allMatchIds).eq("status", "approved").order("created_at", { ascending: true }),
    auth.client.from("league_fixture_deadline_exceptions").select("match_id,extended_until,is_active").in("match_id", allMatchIds).eq("is_active", true),
  ]) : [{ data: [], error: null }, { data: [], error: null }];
  if (rescheduleAnchorsResult.error || exceptionResult.error) return NextResponse.json({ error: rescheduleAnchorsResult.error?.message ?? exceptionResult.error?.message }, { status: 400 });
  const deadlineAnchorByMatch = buildLeagueFixtureAnchorMap(rescheduleAnchorsResult.data ?? []);
  const deadlineExceptionByMatch = buildLeagueFixtureDeadlineExceptionMap(exceptionResult.data ?? []);
  const now = new Date();
  const due = (matchesResult.data ?? []).filter((match) => {
    const reviewUntil = getLeagueFixtureWalkoverReviewUntil(deadlineAnchorByMatch.get(match.id) ?? match.scheduled_for, competitions.get(match.competition_id), deadlineExceptionByMatch.get(match.id) ?? null);
    return Boolean(match.player1_id && match.player2_id && match.player1_id !== match.player2_id && reviewUntil && reviewUntil < now);
  });
  if (!due.length) return NextResponse.json({ fixtures: [] });
  const matchIds = due.map((match) => match.id);
  const [submissionsResult, eventsResult, playersResult, pendingReschedules, pendingWalkovers] = await Promise.all([
    auth.client.from("result_submissions").select("match_id").in("match_id", matchIds).in("status", ["pending", "approved"]),
    auth.client.from("audit_logs").select("entity_id,action,created_at").eq("entity_type", "match").in("entity_id", matchIds).in("action", ["fixture_deadline_walkover_awarded", "fixture_deadline_voided"]),
    auth.client.from("players").select("id,display_name,full_name").in("id", [...new Set(due.flatMap((match) => [match.player1_id, match.player2_id]).filter(Boolean) as string[])]),
    auth.client.from("league_reschedule_requests").select("match_id").in("match_id", matchIds).eq("status", "pending"),
    auth.client.from("masters_walkover_requests").select("match_id").in("match_id", matchIds).eq("status", "pending"),
  ]);
  const queryError = submissionsResult.error || eventsResult.error || playersResult.error || pendingReschedules.error || pendingWalkovers.error;
  if (queryError) return NextResponse.json({ error: queryError.message }, { status: 400 });
  const protectedMatches = new Set([...(submissionsResult.data ?? []), ...(pendingReschedules.data ?? []), ...(pendingWalkovers.data ?? [])].map((row) => String(row.match_id)));
  const closedMatches = new Set((eventsResult.data ?? []).filter((row) => ["fixture_deadline_walkover_awarded", "fixture_deadline_voided"].includes(row.action)).map((row) => String(row.entity_id)));
  const names = new Map((playersResult.data ?? []).map((player) => [player.id, player.full_name?.trim() || player.display_name]));
  return NextResponse.json({ fixtures: due.filter((match) => !protectedMatches.has(match.id) && !closedMatches.has(match.id)).map((match) => ({
    id: match.id,
    competitionName: competitions.get(match.competition_id) || "League",
    playerOne: names.get(match.player1_id ?? "") || "First-named player",
    playerTwo: names.get(match.player2_id ?? "") || "Second-named player",
    reviewUntil: getLeagueFixtureWalkoverReviewUntil(deadlineAnchorByMatch.get(match.id) ?? match.scheduled_for, competitions.get(match.competition_id), deadlineExceptionByMatch.get(match.id) ?? null)?.toISOString() ?? null,
  })) });
}

export async function POST(request: NextRequest) {
  const auth = await authorizeManager(request);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const body = await request.json().catch(() => null);
  const matchId = String(body?.matchId ?? "").trim();
  if (!matchId) return NextResponse.json({ error: "Fixture is required." }, { status: 400 });
  const matchResult = await auth.client.from("matches").select("id,competition_id,scheduled_for,status").eq("id", matchId).maybeSingle();
  if (matchResult.error || !matchResult.data) return NextResponse.json({ error: matchResult.error?.message || "Fixture not found." }, { status: 404 });
  const competitionResult = await auth.client.from("competitions").select("name,competition_format,league_schedule_mode,is_archived,is_completed").eq("id", matchResult.data.competition_id).maybeSingle();
  if (competitionResult.error || !competitionResult.data || competitionResult.data.competition_format !== "league" || competitionResult.data.league_schedule_mode === "one_day" || competitionResult.data.is_archived || competitionResult.data.is_completed) {
    return NextResponse.json({ error: competitionResult.error?.message || "This fixture does not use the weekly deadline workflow." }, { status: 400 });
  }
  const [approvedReschedules, deadlineException] = await Promise.all([
    auth.client.from("league_reschedule_requests").select("match_id,original_scheduled_for,created_at").eq("match_id", matchId).eq("status", "approved").order("created_at", { ascending: true }),
    auth.client.from("league_fixture_deadline_exceptions").select("extended_until").eq("match_id", matchId).eq("is_active", true).maybeSingle(),
  ]);
  if (approvedReschedules.error || deadlineException.error) return NextResponse.json({ error: approvedReschedules.error?.message ?? deadlineException.error?.message }, { status: 400 });
  const deadlineScheduledFor = buildLeagueFixtureAnchorMap(approvedReschedules.data ?? []).get(matchId) ?? matchResult.data.scheduled_for;
  const reviewUntil = getLeagueFixtureWalkoverReviewUntil(deadlineScheduledFor, competitionResult.data?.name, deadlineException.data?.extended_until ?? null);
  if (!reviewUntil || reviewUntil > new Date()) return NextResponse.json({ error: "The fixture's final submission deadline has not passed yet." }, { status: 409 });
  const [submission, reschedule] = await Promise.all([
    auth.client.from("result_submissions").select("id").eq("match_id", matchId).in("status", ["pending", "approved"]).limit(1).maybeSingle(),
    auth.client.from("league_reschedule_requests").select("id").eq("match_id", matchId).eq("status", "pending").limit(1).maybeSingle(),
  ]);
  if (submission.error || reschedule.error) return NextResponse.json({ error: submission.error?.message || reschedule.error?.message }, { status: 400 });
  if (submission.data) return NextResponse.json({ error: "A result has already been submitted. Review it in Results & Approvals instead of voiding the fixture." }, { status: 409 });
  if (reschedule.data) return NextResponse.json({ error: "A reschedule request is recorded for this fixture and must be reviewed before it can be voided." }, { status: 409 });
  try {
    const result = await voidDeadlineFixture(auth.client, matchId, { user: auth.user, role: auth.role });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "The deadline decision could not be saved." }, { status: 400 });
  }
}
