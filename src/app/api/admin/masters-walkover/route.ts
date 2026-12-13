import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { sendMastersWalkoverEmails, WALKOVER_EMAIL_TEMPLATE_VERSION } from "@/lib/masters-walkover-email";

export const maxDuration = 60;

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const superEmail = (process.env.SUPER_ADMIN_EMAIL ?? process.env.NEXT_PUBLIC_SUPER_ADMIN_EMAIL ?? "").trim().toLowerCase();
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function authorize(request: NextRequest) {
  if (!url || !serviceKey || !superEmail) return NextResponse.json({ error: "Walkovers are not configured." }, { status: 503 });
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return NextResponse.json({ error: "Sign in to award a walkover." }, { status: 401 });
  const client = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const { data: { user } } = await client.auth.getUser(token);
  if (!user || user.email?.toLowerCase() !== superEmail) return NextResponse.json({ error: "Only the Super User can award a Masters walkover." }, { status: 403 });
  return { client, user };
}

export async function GET(request: NextRequest) {
  const auth = await authorize(request);
  if (auth instanceof NextResponse) return auth;
  const { client } = auth;
  const countOnly = request.nextUrl.searchParams.get("count") === "1";
  const rows = await client.from("masters_walkover_requests").select("id,match_id,player_id,winner_id,kind,note,created_at", { count: "exact", head: countOnly }).eq("status", "pending").order("created_at");
  if (rows.error) return NextResponse.json({ error: "The walkover queue could not be loaded." }, { status: 500 });
  if (countOnly || !rows.data?.length) return NextResponse.json({ count: rows.count ?? 0, requests: [] });
  const matches = await client.from("matches").select("id,competition_id,player1_id,player2_id,scheduled_for").in("id", rows.data.map((row) => row.match_id));
  const fixtures = matches.data ?? [];
  const [players, competitions] = await Promise.all([
    client.from("players").select("id,full_name,display_name").in("id", [...new Set(fixtures.flatMap((fixture) => [fixture.player1_id, fixture.player2_id]).filter(Boolean))]),
    client.from("competitions").select("id,name,sport_type").in("id", [...new Set(fixtures.map((fixture) => fixture.competition_id))]),
  ]);
  if (matches.error || players.error || competitions.error) return NextResponse.json({ error: "The request details could not be loaded." }, { status: 500 });
  const names = new Map((players.data ?? []).map((player) => [player.id, player.full_name?.trim() || player.display_name]));
  const byId = new Map(fixtures.map((fixture) => [fixture.id, fixture]));
  const leagues = new Map((competitions.data ?? []).map((league) => [league.id, league]));
  return NextResponse.json({ count: rows.count ?? 0, requests: rows.data.map((row) => {
    const fixture = byId.get(row.match_id);
    const league = leagues.get(fixture?.competition_id);
    return { ...row, playerName: names.get(row.player_id), winnerName: names.get(row.winner_id), fixture: `${names.get(fixture?.player1_id) || "Player 1"} vs ${names.get(fixture?.player2_id) || "Player 2"}`, competition: league?.name, scheduledFor: fixture?.scheduled_for, score: league?.sport_type === "snooker" ? "1–0" : "3–0" };
  }) });
}

export async function PATCH(request: NextRequest) {
  const auth = await authorize(request);
  if (auth instanceof NextResponse) return auth;
  const body = await request.json().catch(() => null);
  if (!uuid.test(String(body?.requestId ?? ""))) return NextResponse.json({ error: "Choose a valid request." }, { status: 400 });
  const { data, error } = await auth.client.from("masters_walkover_requests").update({ status: "declined", reviewed_at: new Date().toISOString() })
    .eq("id", body.requestId).eq("status", "pending").select("id").maybeSingle();
  if (error || !data) return NextResponse.json({ error: "The request could not be declined or was already reviewed." }, { status: 409 });
  return NextResponse.json({ ok: true });
}

export async function POST(request: NextRequest) {
  const auth = await authorize(request);
  if (auth instanceof NextResponse) return auth;
  const { client, user } = auth;
  const body = await request.json().catch(() => null);
  const matchId = String(body?.matchId ?? "");
  const winnerId = String(body?.winnerId ?? "");
  if (!uuid.test(matchId) || !uuid.test(winnerId)) return NextResponse.json({ error: "Choose the fixture and the player receiving the walkover." }, { status: 400 });
  if (body?.requestId) {
    const pending = await client.from("masters_walkover_requests").select("id").eq("id", body.requestId).eq("match_id", matchId).eq("winner_id", winnerId).eq("status", "pending").maybeSingle();
    if (pending.error || !pending.data) return NextResponse.json({ error: "This request is no longer waiting for review." }, { status: 409 });
  }
  const { data, error } = await client.rpc("award_masters_walkover", { p_match_id: matchId, p_winner_id: winnerId, p_actor_id: user.id });
  if (error) return NextResponse.json({ error: error.code === "P0001" ? error.message : "The walkover could not be recorded." }, { status: 409 });
  const emails = await sendMastersWalkoverEmails(client, { matchId, winnerId, awarded: Number(data), actorId: user.id, actorEmail: superEmail })
    .catch((error) => {
      console.error("Masters walkover email preparation failed", { matchId, error });
      return { accepted: 0, noEmail: 0, failed: 2 };
    });
  return NextResponse.json({ awarded: data, emails });
}

export async function PUT(request: NextRequest) {
  const auth = await authorize(request);
  if (auth instanceof NextResponse) return auth;
  const { client, user } = auth;
  const body = await request.json().catch(() => null);
  const matchId = String(body?.matchId ?? "");
  const correctRackScoring = body?.correctRackScoring === true;
  if (!uuid.test(matchId)) return NextResponse.json({ error: "Choose a valid fixture." }, { status: 400 });

  const [latest, frames] = await Promise.all([
    client.from("audit_logs").select("id,created_at,meta").eq("entity_type", "match").eq("entity_id", matchId)
      .eq("action", "match_walkover_awarded").order("created_at", { ascending: false }).limit(1).maybeSingle(),
    client.from("frames").select("winner_player_id,masters_walkover_award").eq("match_id", matchId),
  ]);
  const award = latest.data;
  const winnerId = award?.meta?.winner_player_id;
  const awarded = award?.meta?.awardedScore === "3-0" ? 3 : award?.meta?.awardedScore === "1-0" ? 1 : 0;
  if (latest.error || frames.error || !award || !uuid.test(String(winnerId ?? "")) || !awarded ||
      frames.data?.length !== awarded || frames.data.some((frame) => !frame.masters_walkover_award || frame.winner_player_id !== winnerId)) {
    return NextResponse.json({ error: "The saved Masters walkover could not be verified. No emails were sent." }, { status: 409 });
  }
  if (correctRackScoring && awarded !== 3) return NextResponse.json({ error: "The rack-scoring correction applies only to Masters Pool." }, { status: 400 });
  const previous = await client.from("audit_logs").select("action,meta").eq("entity_type", "match").eq("entity_id", matchId)
    .gte("created_at", award.created_at).in("action", ["masters_walkover_email_failed", "masters_walkover_email_accepted"]);
  if (previous.error) return NextResponse.json({ error: "Email history could not be checked. No emails were sent." }, { status: 500 });
  const requiredAction = correctRackScoring ? "masters_walkover_email_accepted" : "masters_walkover_email_failed";
  const accepted = new Set(previous.data.filter((row) => row.action === "masters_walkover_email_accepted" &&
    (!correctRackScoring || row.meta?.template_version === WALKOVER_EMAIL_TEMPLATE_VERSION)).map((row) => row.meta?.player_id));
  const playerIds = [...new Set(previous.data.filter((row) => row.action === requiredAction)
    .map((row) => String(row.meta?.player_id ?? "")).filter((id) => uuid.test(id) && !accepted.has(id)))];
  if (!playerIds.length) return NextResponse.json({ emails: { accepted: 0, noEmail: 0, failed: 0 } });
  try {
    const emails = await sendMastersWalkoverEmails(client, {
      matchId, winnerId, awarded, actorId: user.id, actorEmail: superEmail, retry: { awardId: String(award.id), playerIds, correctRackScoring },
    });
    return NextResponse.json({ emails });
  } catch (error) {
    console.error("Masters walkover notification retry failed", { matchId, error });
    return NextResponse.json({ error: "The failed emails could not be retried. The walkover was not changed." }, { status: 500 });
  }
}
