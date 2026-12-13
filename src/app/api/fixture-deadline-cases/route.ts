import { NextRequest, NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { buildLeagueFixtureAnchorMap, getAvailableFixtureRescheduleWeeks, getLeagueFixtureEffectiveFinalDeadline, getLeagueFixtureWalkoverReviewUntil } from "@/lib/league-deadline";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type DeadlineMatch = {
  id: string;
  competition_id: string;
  player1_id: string | null;
  player2_id: string | null;
  team1_player1_id: string | null;
  team1_player2_id: string | null;
  team2_player1_id: string | null;
  team2_player2_id: string | null;
  scheduled_for: string | null;
  status: string;
  is_archived: boolean | null;
};

type DeadlineCompetition = {
  id: string;
  name: string;
  competition_format: string;
  league_schedule_mode: string | null;
  is_archived: boolean | null;
  is_completed: boolean | null;
};

async function authorize(request: NextRequest) {
  if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) return { error: "Server is not configured.", status: 500 } as const;
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return { error: "Unauthorized.", status: 401 } as const;
  const authClient = createClient(supabaseUrl, supabaseAnonKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const userResult = await authClient.auth.getUser(token);
  if (!userResult.data.user) return { error: "Unauthorized.", status: 401 } as const;
  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const appUserResult = await admin.from("app_users").select("id,linked_player_id,role").eq("id", userResult.data.user.id).maybeSingle();
  if (!appUserResult.data) return { error: "Your account is not linked to a player profile.", status: 403 } as const;
  return { admin, user: userResult.data.user, appUser: appUserResult.data } as const;
}

async function loadContext(admin: SupabaseClient, matchId: string) {
  const matchResult = await admin.from("matches").select("id,competition_id,player1_id,player2_id,team1_player1_id,team1_player2_id,team2_player1_id,team2_player2_id,scheduled_for,status,is_archived").eq("id", matchId).maybeSingle();
  if (matchResult.error || !matchResult.data) return { error: matchResult.error?.message ?? "Fixture not found." } as const;
  const match = matchResult.data as unknown as DeadlineMatch;
  const competitionResult = await admin.from("competitions").select("id,name,competition_format,league_schedule_mode,is_archived,is_completed").eq("id", match.competition_id).maybeSingle();
  if (competitionResult.error || !competitionResult.data) return { error: competitionResult.error?.message ?? "Competition not found." } as const;
  return { match, competition: competitionResult.data as unknown as DeadlineCompetition } as const;
}

function isParticipant(match: DeadlineMatch, playerId: string | null) {
  return Boolean(playerId && [match.player1_id, match.player2_id, match.team1_player1_id, match.team1_player2_id, match.team2_player1_id, match.team2_player2_id].includes(playerId));
}

async function loadRescheduleStatus(admin: SupabaseClient, match: DeadlineMatch, competition: DeadlineCompetition) {
  const [requests, submissions] = await Promise.all([
    admin.from("league_reschedule_requests").select("match_id,status,original_scheduled_for,requested_scheduled_for,created_at").eq("match_id", match.id).in("status", ["pending", "approved"]).order("created_at", { ascending: true }).order("id", { ascending: true }),
    admin.from("result_submissions").select("id").eq("match_id", match.id).in("status", ["pending", "approved"]).limit(1),
  ]);
  if (requests.error || submissions.error) return null;
  const rows = requests.data ?? [];
  const approved = rows.filter((row) => row.status === "approved");
  const originalWeek = buildLeagueFixtureAnchorMap(approved).get(match.id) ?? match.scheduled_for;
  const approvedWeek = approved.at(-1)?.requested_scheduled_for ?? null;
  const pendingWeek = rows.find((row) => row.status === "pending")?.requested_scheduled_for ?? null;
  const hasOpponents = Boolean(match.player1_id && match.player2_id && match.player1_id !== match.player2_id)
    || Boolean(match.team1_player1_id && match.team2_player1_id && match.team1_player1_id !== match.team2_player1_id);
  const availableWeeks = !pendingWeek && !submissions.data?.length && !match.is_archived && ["pending", "in_progress"].includes(match.status)
    && hasOpponents
    && competition.competition_format === "league" && competition.league_schedule_mode !== "one_day" && !competition.is_archived && !competition.is_completed
    ? getAvailableFixtureRescheduleWeeks(originalWeek, approvedWeek, competition.name, new Date()) : [];
  return { originalWeek, approvedWeek, pendingWeek, availableWeeks };
}

export async function GET(request: NextRequest) {
  const auth = await authorize(request);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const matchId = request.nextUrl.searchParams.get("matchId")?.trim() ?? "";
  if (!UUID_PATTERN.test(matchId)) return NextResponse.json({ error: "A valid fixture is required." }, { status: 400 });
  const context = await loadContext(auth.admin, matchId);
  if ("error" in context) return NextResponse.json({ error: context.error }, { status: 404 });
  const { match, competition } = context;
  const participant = isParticipant(match, auth.appUser.linked_player_id);
  const manager = ["admin", "owner", "super"].includes(String(auth.appUser.role ?? ""));
  if (!participant && !manager) return NextResponse.json({ error: "You cannot view this fixture deadline case." }, { status: 403 });
  const eventsResult = await auth.admin
    .from("audit_logs")
    .select("id,action,meta,created_at")
    .eq("entity_type", "match")
    .eq("entity_id", matchId)
    .eq("action", "fixture_deadline_review_opened")
    .order("created_at", { ascending: false });
  if (eventsResult.error) return NextResponse.json({ error: eventsResult.error.message }, { status: 400 });
  const openedEvent = (eventsResult.data ?? []).find((event) => event.action === "fixture_deadline_review_opened");
  const reschedule = await loadRescheduleStatus(auth.admin, match, competition);
  const deadlineException = await auth.admin.from("league_fixture_deadline_exceptions").select("extended_until").eq("match_id", matchId).eq("is_active", true).maybeSingle();
  if (!reschedule || deadlineException.error) return NextResponse.json({ error: "Could not load the fixture deadline." }, { status: 400 });
  const deadlineScheduledFor = reschedule.originalWeek;
  const finalDeadline = getLeagueFixtureEffectiveFinalDeadline(deadlineScheduledFor, competition.name, deadlineException.data?.extended_until ?? null)?.toISOString() ?? null;
  const reviewUntil = getLeagueFixtureWalkoverReviewUntil(deadlineScheduledFor, competition.name, deadlineException.data?.extended_until ?? null)?.toISOString() ?? null;
  const deadlineCase = openedEvent
    ? { id: openedEvent.id, status: "pending_evidence", final_deadline: finalDeadline, review_until: reviewUntil, evidence_note: null, evidence_submitted_at: null }
    : null;
  return NextResponse.json({
    case: deadlineCase,
    firstNamedPlayerId: match.player1_id,
    finalDeadline,
    claimWindowOpens: finalDeadline,
    reviewUntil,
    reschedule,
  });
}

export async function POST(request: NextRequest) {
  const auth = await authorize(request);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const body = await request.json().catch(() => null);
  if (body?.action !== "request-reschedule") {
    return NextResponse.json({ error: "Scheduling evidence is no longer used for deadline outcomes. Record the result or request a reschedule." }, { status: 410 });
  }
  const matchId = String(body.matchId ?? "");
  const requestedWeek = String(body.requestedWeek ?? "");
  const note = typeof body.note === "string" ? body.note.trim() : "";
  if (!UUID_PATTERN.test(matchId) || !/^\d{4}-\d{2}-\d{2}$/.test(requestedWeek) || note.length < 5 || note.length > 400) {
    return NextResponse.json({ error: "Choose an available week and briefly explain the exceptional reason." }, { status: 400 });
  }
  const context = await loadContext(auth.admin, matchId);
  if ("error" in context) return NextResponse.json({ error: "Fixture not found." }, { status: 404 });
  if (!isParticipant(context.match, auth.appUser.linked_player_id)) {
    return NextResponse.json({ error: "Only fixture participants can request a different week." }, { status: 403 });
  }
  const status = await loadRescheduleStatus(auth.admin, context.match, context.competition);
  if (!status) return NextResponse.json({ error: "Could not verify available playing weeks." }, { status: 503 });
  if (!status.originalWeek || !status.availableWeeks.includes(requestedWeek)) {
    return NextResponse.json({ error: "That week is no longer available within the original four-week window, or a result or request is already awaiting review." }, { status: 409 });
  }
  const inserted = await auth.admin.from("league_reschedule_requests").insert({
    match_id: matchId, competition_id: context.match.competition_id, requester_user_id: auth.user.id,
    requester_player_id: auth.appUser.linked_player_id, original_scheduled_for: status.originalWeek,
    requested_scheduled_for: requestedWeek, status: "pending", note,
  });
  if (inserted.error) return NextResponse.json({
    error: inserted.error.code === "23505" ? "A reschedule request is already awaiting review for this fixture." : "The reschedule request could not be saved.",
  }, { status: inserted.error.code === "23505" ? 409 : 500 });
  return NextResponse.json({ ok: true, pendingWeek: requestedWeek });
}
