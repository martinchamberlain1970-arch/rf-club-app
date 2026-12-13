import { NextRequest, NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { brandedEmail, escapeEmailHtml } from "@/lib/email-template";
import { buildLeagueFixtureAnchorMap, buildLeagueFixtureDeadlineExceptionMap, getAvailableFixtureRescheduleWeeks, getLeagueFixtureDeadline, getLeagueFixtureFinalDeadline, getLeagueFixtureEffectiveFinalDeadline, getLeagueFixturePlayingCutoff } from "@/lib/league-deadline";
import { hasMailerConfig, sendEmail } from "@/lib/mailer";
import { mastersWalkoverAnnouncement, mastersWalkoverAnnouncementEmail } from "@/lib/masters-walkover-announcement";
import { fixtureDigestEmail, fixtureDigestStatus } from "@/lib/fixture-digest-status";
import { fixtureEmailUrl, fixtureSignInUrl, myFixturesUrl } from "@/lib/fixture-email-links";
import { sundayFixtureStatus, sundayRescheduleWeeks, type SundayFixtureStatus } from "@/lib/sunday-fixture-roundup";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const cronSecret = process.env.LEGACY_LEAGUE_CRON_SECRET;
const catchUpDate = "2026-12-13";
const catchUpMessage = "Please bring your Masters Pool and Snooker fixtures up to date by Sunday 13 December. If you’ve played, enter the result. If you haven’t, agree a time or request a permitted reschedule in the app. If you’ve already submitted a result or request, there’s no need to submit again. Sunday is a catch-up target, not an extension or a replacement for the final deadlines shown below.";
export const maxDuration = 120;

type DigestMatch = {
  id: string;
  competition_id: string;
  player1_id: string;
  player2_id: string;
  scheduled_for: string;
  round_no: number | null;
};

type DigestItem = {
  matchId: string;
  competitionName: string;
  opponentName: string;
  weekBeginning: string;
  finalDeadline: Date;
  playCutoff: Date;
  fixtureUrl: string;
  status: "scheduled" | "outstanding" | "deadline_passed" | "result_review" | "reschedule_review";
  sunday?: { status: SundayFixtureStatus; detail: string };
};

function londonDateIso(value = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(value);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function addDays(value: string, days: number) {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days, 12, 0, 0)).toISOString().slice(0, 10);
}

function displayWeek(value: string) {
  return new Date(`${value}T12:00:00Z`).toLocaleDateString("en-GB", { timeZone: "Europe/London", weekday: "short", day: "numeric", month: "short" });
}

function displayDeadline(value: Date) {
  return value.toLocaleString("en-GB", { timeZone: "Europe/London", weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit", hour12: true });
}

function deadlineLines(item: DigestItem) {
  const submission = `Final deadline to submit a result or reschedule request: ${displayDeadline(item.finalDeadline)}`;
  return item.playCutoff < item.finalDeadline ? [`Finish playing by: ${displayDeadline(item.playCutoff)}`, submission] : [submission];
}

const sundayGroups = [
  ["due_today", "Due today — at risk of being voided"],
  ["expired", "Submission deadline passed — organiser decision needed"],
  ["exception", "Outside the usual window — exception already agreed"],
  ["reschedule", "Still in the playing window — reschedule can be requested"],
  ["play", "Still to play — no standard reschedule available"],
  ["review", "Already submitted — awaiting organiser review"],
] as const;

function sundayDetail(status: SundayFixtureStatus, options: {
  pendingResult: boolean; pendingReschedule: boolean; approvedReschedule: boolean;
  exceptionalDeadline: boolean; normalDeadline: Date; rescheduleWeeks: string[];
}) {
  const approved = options.approvedReschedule ? " An approved move is already recorded; contact the organiser if it needs changing again." : "";
  const normal = options.exceptionalDeadline ? ` The usual deadline was ${displayDeadline(options.normalDeadline)}; the deadline shown above includes an approved exception.` : "";
  if (status === "review") return (options.pendingResult
    ? "Your fixture has a result awaiting review. No need to submit it again."
    : "A reschedule request is awaiting approval. The proposed date is not confirmed; don’t submit another request.") + normal;
  if (status === "expired") return "The final deadline has passed. If you’ve already played, submit the result now while the fixture is still open. The organiser can void it with no points if it remains unresolved. A standard reschedule is no longer available; contact the organiser if you need an exception." + normal;
  if (status === "due_today") return "If you’ve played, submit the result today. No later week remains within the standard window. If you can’t play by the cut-off, contact the organiser about an exception. The fixture can be voided with no points to either player if it remains unresolved." + normal;
  if (status === "exception") return "The organiser has granted extra time. Follow the updated dates above, or contact the organiser if you still can’t play." + normal;
  if (status === "reschedule") return `If you need to move the fixture for an exceptional reason, you can request the week beginning ${options.rescheduleWeeks.map(displayWeek).join(" or ")}. A move is not confirmed until approved.`;
  return "Arrange to play and submit the result by the times shown above." + (approved || " Contact the organiser if you need an exception.") + normal;
}

function itemStatus(item: DigestItem) {
  if (item.sunday) return item.sunday.detail;
  if (item.status === "result_review") return "Result submitted — awaiting review. No need to submit again.";
  if (item.status === "reschedule_review") return "Reschedule requested — awaiting approval. The requested date is not confirmed.";
  if (item.status === "deadline_passed") return "Final deadline passed. If you’ve already played, submit the result while the fixture is still open. The organiser can void it with no points if it remains unresolved.";
  return "If no result or valid reschedule is recorded by the final deadline, the fixture can be voided with no points to either player.";
}

function itemHtml(item: DigestItem) {
  const overdue = item.sunday ? ["due_today", "expired"].includes(item.sunday.status) : item.status === "deadline_passed";
  return `<div style="margin:0 0 12px;padding:14px;border:1px solid ${overdue ? "#fecaca" : "#dbeafe"};border-radius:12px;background:${overdue ? "#fff7f7" : "#f8fbff"}">
    <div style="font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:${overdue ? "#b91c1c" : "#0369a1"}">${escapeEmailHtml(item.competitionName)}</div>
    <div style="margin-top:5px;font-size:17px;font-weight:700;color:#0f172a">vs ${escapeEmailHtml(item.opponentName)}</div>
    <div style="margin-top:6px;font-size:14px;color:#475569">Week beginning ${escapeEmailHtml(displayWeek(item.weekBeginning))}</div>
    ${deadlineLines(item).map((line) => `<div style="margin-top:6px;font-size:13px;color:${overdue ? "#991b1b" : "#475569"}"><strong>${escapeEmailHtml(line)}</strong></div>`).join("")}
    <div style="margin-top:6px;font-size:13px;color:${overdue ? "#991b1b" : "#475569"}">${escapeEmailHtml(itemStatus(item))}</div>
    <div style="margin-top:9px"><a href="${escapeEmailHtml(item.fixtureUrl)}" style="font-size:13px;font-weight:700;color:#047857">Open fixture</a></div>
  </div>`;
}

export async function GET(request: NextRequest) {
  const sunday = request.nextUrl.searchParams.get("mode") === "sunday";
  const expectedSecret = sunday ? process.env.CRON_SECRET : cronSecret;
  const authenticated = expectedSecret && request.headers.get("authorization") === `Bearer ${expectedSecret}`;
  if (!authenticated && (sunday || expectedSecret || !request.headers.get("x-vercel-cron"))) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  if (!supabaseUrl || !serviceRoleKey || !hasMailerConfig()) return NextResponse.json({ error: "Server email is not configured." }, { status: 500 });
  if (sunday && londonDateIso() < "2026-12-13") {
    return NextResponse.json({ ok: true, sent: 0, reason: "The Sunday roundup starts on 13 December 2026." });
  }
  const client = createClient(supabaseUrl, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } });
  return runDigest(client, undefined, sunday);
}

export async function POST(request: NextRequest) {
  if (!supabaseUrl || !serviceRoleKey || !hasMailerConfig()) return NextResponse.json({ error: "Server email is not configured." }, { status: 500 });
  const token = request.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  const client = createClient(supabaseUrl, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const { data: { user } } = await client.auth.getUser(token);
  if (!user) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  const { data: profile, error } = await client.from("app_users").select("role").eq("id", user.id).maybeSingle();
  const superEmail = (process.env.SUPER_ADMIN_EMAIL ?? process.env.NEXT_PUBLIC_SUPER_ADMIN_EMAIL ?? process.env.NEXT_PUBLIC_OWNER_EMAIL ?? "").trim().toLowerCase();
  if (error || (!["owner", "super"].includes(profile?.role) && !(superEmail && user.email?.toLowerCase() === superEmail))) {
    return NextResponse.json({ error: "Super User access required." }, { status: 403 });
  }
  const today = londonDateIso();
  if (today < "2026-12-08" || today > catchUpDate) return NextResponse.json({ error: "This one-off campaign is outside its sending dates." }, { status: 410 });
  const body = await request.json().catch(() => null);
  if (!["preview", "send"].includes(body?.action)) return NextResponse.json({ error: "Choose preview or send." }, { status: 400 });
  if (body.campaign != null && body.campaign !== mastersWalkoverAnnouncement) return NextResponse.json({ error: "Unknown campaign." }, { status: 400 });
  const walkoverAnnouncement = body.campaign === mastersWalkoverAnnouncement;
  if (walkoverAnnouncement && today !== catchUpDate) return NextResponse.json({ error: "This is a one-off announcement for 13 December." }, { status: 410 });
  return runDigest(client, { userId: user.id, email: user.email, preview: body.action === "preview", walkoverAnnouncement });
}

async function runDigest(client: SupabaseClient, catchUp?: { userId: string; email?: string; preview: boolean; walkoverAnnouncement?: boolean }, sunday = false) {
  const now = new Date();
  const today = londonDateIso(now);
  const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
  if (!catchUp && weekday !== (sunday ? 0 : 1)) {
    return NextResponse.json({ ok: true, sent: 0, reason: sunday ? "The roundup runs on Sundays." : "The weekly digest runs on Mondays." });
  }
  const weekStart = addDays(today, -((weekday + 6) % 7));
  const windowEnd = addDays(weekStart, 7);
  const auditAction = catchUp?.walkoverAnnouncement ? mastersWalkoverAnnouncement : catchUp ? "masters_catch_up_20261213" : sunday ? "fixture_sunday_roundup" : "fixture_weekly_digest";

  let competitionsQuery = client.from("competitions").select("id,name").eq("competition_format", "league").neq("league_schedule_mode", "one_day").eq("is_archived", false).eq("is_completed", false);
  if (catchUp) competitionsQuery = competitionsQuery.in("name", ["Greenhithe Legion Masters Pool 2026", "Greenhithe Legion Masters Snooker 2026"]);
  const competitionsResult = await competitionsQuery;
  if (competitionsResult.error) return NextResponse.json({ error: competitionsResult.error.message }, { status: 400 });
  const competitions = new Map((competitionsResult.data ?? []).map((row) => [row.id as string, String(row.name)]));
  if (catchUp && competitions.size !== 2) return NextResponse.json({ error: "Both Masters competitions could not be verified." }, { status: 409 });
  if (!competitions.size) return NextResponse.json({ ok: true, sent: 0, skipped: 0 });
  const [matchesResult, entriesResult] = await Promise.all([
    client.from("matches").select("id,competition_id,player1_id,player2_id,scheduled_for,round_no").in("competition_id", [...competitions.keys()]).eq("is_archived", false).in("status", ["pending", "in_progress"]),
    client.from("competition_entries").select("id,competition_id,player_id,public_signup_id,fixture_access_token").in("competition_id", [...competitions.keys()]).eq("status", "approved").not("player_id", "is", null),
  ]);
  if (matchesResult.error || entriesResult.error) return NextResponse.json({ error: matchesResult.error?.message ?? entriesResult.error?.message }, { status: 400 });
  const entries = entriesResult.data ?? [];
  const eligibleEntries = new Set(entries.map((entry) => `${entry.competition_id}:${entry.player_id}`));
  const matches = (matchesResult.data ?? []).filter((match) => match.player1_id && match.player2_id && match.player1_id !== match.player2_id && match.scheduled_for
    && eligibleEntries.has(`${match.competition_id}:${match.player1_id}`) && eligibleEntries.has(`${match.competition_id}:${match.player2_id}`)) as DigestMatch[];
  const matchIds = matches.map((match) => match.id);
  const playerIds = [...new Set(entries.map((entry) => entry.player_id as string))];
  if (!playerIds.length) return NextResponse.json({ ok: true, sent: 0, skipped: 0 });
  const empty = { data: [], error: null };
  const [playersResult, linkedUsersResult, submissionResult, rescheduleResult, priorDigestResult, exceptionResult] = await Promise.all([
    client.from("players").select("id,display_name,full_name").in("id", playerIds),
    client.from("app_users").select("id,linked_player_id,email").in("linked_player_id", playerIds),
    matchIds.length ? client.from("result_submissions").select("match_id,status").in("match_id", matchIds).in("status", ["pending", "approved"]) : empty,
    matchIds.length ? client.from("league_reschedule_requests").select("match_id,status,original_scheduled_for,requested_scheduled_for,created_at").in("match_id", matchIds).in("status", ["pending", "approved"]).order("created_at", { ascending: true }) : empty,
    catchUp ? client.from("audit_logs").select("entity_id,meta").eq("entity_type", "player").eq("action", `${auditAction}_sent`)
      : client.from("audit_logs").select("entity_id,meta").eq("entity_type", "player").eq("action", `${auditAction}_sent`).filter("meta->>week_start", "eq", weekStart).gte("created_at", `${weekStart}T00:00:00Z`),
    matchIds.length ? client.from("league_fixture_deadline_exceptions").select("match_id,extended_until,is_active").in("match_id", matchIds).eq("is_active", true) : empty,
  ]);
  const queryError = playersResult.error || linkedUsersResult.error || submissionResult.error || rescheduleResult.error || priorDigestResult.error || exceptionResult.error;
  if (queryError) {
    return NextResponse.json({ error: queryError.message }, { status: 400 });
  }
  const signupIds = entries.map((entry) => entry.public_signup_id).filter(Boolean) as string[];
  const [signupResult, contactsResult] = await Promise.all([
    signupIds.length ? client.from("public_competition_signups").select("id,email").in("id", signupIds) : Promise.resolve({ data: [], error: null }),
    entries.length ? client.from("competition_entry_contacts").select("competition_entry_id,email").in("competition_entry_id", entries.map((entry) => entry.id)) : Promise.resolve({ data: [], error: null }),
  ]);
  if (signupResult.error || contactsResult.error) return NextResponse.json({ error: signupResult.error?.message ?? contactsResult.error?.message }, { status: 400 });

  const names = new Map((playersResult.data ?? []).map((player) => [player.id, player.full_name?.trim() || player.display_name]));
  const linkedByPlayer = new Map((linkedUsersResult.data ?? []).map((user) => [user.linked_player_id, user]));
  const entryByCompetitionPlayer = new Map(entries.map((entry) => [`${entry.competition_id}:${entry.player_id}`, entry]));
  const signupById = new Map((signupResult.data ?? []).map((signup) => [signup.id, signup]));
  const contactByEntry = new Map((contactsResult.data ?? []).map((contact) => [contact.competition_entry_id, contact]));
  const contactForPlayer = (playerId: string) => {
    const candidateEntries = entries.filter((entry) => entry.player_id === playerId);
    return fixtureDigestEmail({
      savedContacts: candidateEntries.map((entry) => contactByEntry.get(entry.id)?.email),
      signupContacts: candidateEntries.map((entry) => signupById.get(entry.public_signup_id ?? "")?.email),
      linkedEmail: linkedByPlayer.get(playerId)?.email,
      sunday,
    });
  };
  if (catchUp?.walkoverAnnouncement) {
    const sentAddresses = new Set((priorDigestResult.data ?? []).map((row) => row.meta?.recipient));
    const sentPlayers = new Set((priorDigestResult.data ?? []).map((row) => row.entity_id));
    const recipients = new Map<string, string>();
    let noEmail = 0;
    for (const playerId of playerIds) {
      const email = contactForPlayer(playerId)?.toLowerCase();
      if (!email) { noEmail += 1; continue; }
      if (!sentPlayers.has(playerId) && !sentAddresses.has(email) && !recipients.has(email)) recipients.set(email, playerId);
    }
    let sent = 0;
    let failed = 0;
    let auditFailures = 0;
    if (!catchUp.preview) {
      const content = mastersWalkoverAnnouncementEmail();
      for (const [email, playerId] of recipients) {
        try {
          await new Promise((resolve) => setTimeout(resolve, 650));
          const key = createHash("sha256").update(email).digest("hex");
          const delivery = await sendEmail({ ...content, to: email, replyTo: null, retryRateLimit: true, idempotencyKey: `${auditAction}/${key}` });
          sent += 1;
          const audit = await client.from("audit_logs").insert({ actor_user_id: catchUp.userId, actor_email: catchUp.email ?? null, actor_role: "super", action: `${auditAction}_sent`, entity_type: "player", entity_id: playerId, summary: "Masters fixture procedure announcement accepted by Resend.", meta: { recipient: email, provider: delivery.provider, message_id: delivery.messageId } });
          if (audit.error) auditFailures += 1;
        } catch {
          failed += 1;
        }
      }
    }
    return NextResponse.json({ sent, failed, noEmail, alreadySent: sentAddresses.size, ready: recipients.size, totalPlayers: playerIds.length, auditFailures });
  }
  const approvedResults = new Set((submissionResult.data ?? []).filter((row) => row.status === "approved").map((row) => row.match_id));
  const pendingResults = new Set((submissionResult.data ?? []).filter((row) => row.status === "pending").map((row) => row.match_id));
  const pendingReschedules = new Set((rescheduleResult.data ?? []).filter((row) => row.status === "pending").map((row) => row.match_id));
  const deadlineAnchorByMatch = buildLeagueFixtureAnchorMap((rescheduleResult.data ?? []).filter((row) => row.status === "approved"));
  const deadlineExceptionByMatch = buildLeagueFixtureDeadlineExceptionMap(exceptionResult.data ?? []);
  const latestApprovedRescheduleByMatch = new Map<string, { requested_scheduled_for: string }>();
  for (const row of rescheduleResult.data ?? []) if (row.status === "approved") latestApprovedRescheduleByMatch.set(row.match_id, row);
  const alreadySent = new Set((priorDigestResult.data ?? []).map((row) => row.entity_id));
  let sent = 0;
  let skipped = 0;
  let noEmail = 0;
  let failed = 0;
  let ready = 0;
  let auditFailures = 0;

  for (const playerId of playerIds) {
    if (alreadySent.has(playerId)) { skipped += 1; continue; }
    const linkedUser = linkedByPlayer.get(playerId);
    const playerMatches = matches.filter((match) => !approvedResults.has(match.id) && (match.player1_id === playerId || match.player2_id === playerId));
    const upcoming: DigestItem[] = [];
    const outstanding: DigestItem[] = [];
    const awaitingReview: DigestItem[] = [];
    for (const match of playerMatches) {
      const competitionName = competitions.get(match.competition_id);
      if (!competitionName) continue;
      const deadlineScheduledFor = deadlineAnchorByMatch.get(match.id) ?? match.scheduled_for;
      const displayScheduledFor = latestApprovedRescheduleByMatch.get(match.id)?.requested_scheduled_for ?? match.scheduled_for;
      const originalDeadline = getLeagueFixtureDeadline(deadlineScheduledFor, competitionName);
      const exceptionUntil = deadlineExceptionByMatch.get(match.id) ?? null;
      const finalDeadline = getLeagueFixtureEffectiveFinalDeadline(deadlineScheduledFor, competitionName, exceptionUntil);
      if (!originalDeadline || !finalDeadline) continue;
      const pendingResult = pendingResults.has(match.id);
      const pendingReschedule = pendingReschedules.has(match.id);
      const approvedReschedule = latestApprovedRescheduleByMatch.has(match.id);
      const normalDeadline = sunday ? getLeagueFixtureFinalDeadline(deadlineScheduledFor, competitionName) : null;
      const rescheduleWeeks = sunday && normalDeadline && linkedUser ? sundayRescheduleWeeks(getAvailableFixtureRescheduleWeeks(
        deadlineScheduledFor, latestApprovedRescheduleByMatch.get(match.id)?.requested_scheduled_for, competitionName, now,
      ), deadlineScheduledFor) : [];
      const sundayStatus = normalDeadline ? sundayFixtureStatus({
        now, today, originalWeek: deadlineScheduledFor.slice(0, 10),
        approvedWeek: latestApprovedRescheduleByMatch.get(match.id)?.requested_scheduled_for.slice(0, 10) ?? null,
        normalDeadline, finalDeadline, finalDate: londonDateIso(finalDeadline),
        pendingResult, pendingReschedule, rescheduleWeeks,
      }) : null;
      if (sunday && !sundayStatus) continue;
      const status = fixtureDigestStatus({
        hasPendingResult: pendingResult, hasPendingReschedule: pendingReschedule,
        scheduledFor: displayScheduledFor, weekStart, windowEnd, originalDeadline, finalDeadline, now,
      }) ?? (sundayStatus ? "outstanding" : null);
      if (!status) continue;
      const entry = entryByCompetitionPlayer.get(`${match.competition_id}:${playerId}`);
      const item: DigestItem = {
        matchId: match.id,
        competitionName,
        opponentName: names.get(match.player1_id === playerId ? match.player2_id : match.player1_id) || "Opponent",
        weekBeginning: displayScheduledFor,
        finalDeadline,
        playCutoff: getLeagueFixturePlayingCutoff(finalDeadline, competitionName),
        fixtureUrl: fixtureEmailUrl(match.id, Boolean(linkedUser), entry?.fixture_access_token),
        status,
        ...(sundayStatus && normalDeadline ? { sunday: { status: sundayStatus, detail: sundayDetail(sundayStatus, {
          pendingResult, pendingReschedule, approvedReschedule, exceptionalDeadline: finalDeadline > normalDeadline, normalDeadline, rescheduleWeeks,
        }) } } : {}),
      };
      if (status === "result_review" || status === "reschedule_review") awaitingReview.push(item);
      else if (status === "scheduled") upcoming.push(item);
      else outstanding.push(item);
    }
    if (sunday && !upcoming.length && !outstanding.length && !awaitingReview.length) continue;
    const email = contactForPlayer(playerId);
    if (!email) { skipped += 1; noEmail += 1; continue; }
    ready += 1;
    if (catchUp?.preview) continue;
    const playerName = names.get(playerId) || "Player";
    const byDeadline = (a: DigestItem, b: DigestItem) => a.finalDeadline.getTime() - b.finalDeadline.getTime();
    const groups = (sunday ? sundayGroups.map(([status, heading]) => ({
      heading, items: [...upcoming, ...outstanding, ...awaitingReview].filter((item) => item.sunday?.status === status).sort(byDeadline),
    })) : [
      { heading: "Scheduled this week", items: upcoming.sort((a, b) => a.weekBeginning.localeCompare(b.weekBeginning)) },
      { heading: "Other outstanding fixtures", items: outstanding.sort(byDeadline) },
      { heading: "Awaiting organiser review", items: awaitingReview.sort(byDeadline) },
    ]).filter(({ items }) => items.length);
    const clearMessage = "You have no fixtures scheduled this week and no outstanding fixtures or requests awaiting review.";
    const sections = groups.map(({ heading, items }) =>
      `<h2 style="margin:22px 0 10px;font-size:19px;color:#0f172a">${heading}</h2>${items.map(itemHtml).join("")}`
    ).join("") || `<p>${clearMessage}</p>`;
    const intro = catchUp ? catchUpMessage : sunday ? "Here are your outstanding club fixtures across competitions. Start with any due today. If you’ve already played, submit the result rather than requesting a move." : `Here is your Monday Rack & Frame fixture update for the week beginning ${displayWeek(weekStart)}.`;
    const textLines = [
      `Hi ${playerName.split(/\s+/)[0]},`,
      "",
      `${intro} All times are UK time.`,
      "",
      ...groups.flatMap(({ heading, items }) => [heading, ...items.flatMap((item) => [
        `${item.competitionName} — vs ${item.opponentName} — week beginning ${displayWeek(item.weekBeginning)}`, ...deadlineLines(item), itemStatus(item), item.fixtureUrl,
      ]), ""]),
      ...(groups.length ? [] : [clearMessage]),
      "",
      `Open My Fixtures: ${myFixturesUrl}`,
      `If prompted, sign in to Rack & Frame Club: ${fixtureSignInUrl}`,
      "",
      "Rack & Frame Club",
    ];
    const html = brandedEmail({
      eyebrow: catchUp ? "Masters catch-up" : sunday ? "Sunday outstanding-fixture roundup" : "Monday fixture update",
      title: "Your fixtures and outstanding matches",
      intro: `Hi ${playerName.split(/\s+/)[0]}, ${intro} All times are UK time.`,
      bodyHtml: `${sections}<p style="margin:18px 0 0;font-size:13px">If a button does not open, copy this address into your browser and sign in if prompted:<br><a href="${myFixturesUrl}">${myFixturesUrl}</a></p>`,
      primaryButton: { label: "Open My Fixtures", url: myFixturesUrl },
      footerNote: "This update is from Rack & Frame Club. Replies are not monitored.",
    });
    try {
      if (catchUp || sunday) await new Promise((resolve) => setTimeout(resolve, 650));
      const result = await sendEmail({ to: email, subject: catchUp ? "Masters Pool & Snooker — fixture catch-up by Sunday 13 December" : sunday ? `Your outstanding club fixtures — ${displayWeek(today)}` : `Your Rack & Frame fixture update — ${displayWeek(weekStart)}`, text: textLines.join("\n"), html, replyTo: null, idempotencyKey: catchUp ? `${auditAction}/${playerId}` : sunday ? `${auditAction}/${today}/${playerId}` : undefined, retryRateLimit: sunday });
      sent += 1;
      const audit = await client.from("audit_logs").insert({ actor_user_id: catchUp?.userId ?? null, actor_email: catchUp?.email ?? null, actor_role: catchUp ? "super" : "system", action: `${auditAction}_sent`, entity_type: "player", entity_id: playerId, summary: `${catchUp ? "Masters catch-up email" : sunday ? "Sunday fixture roundup" : "Monday fixture digest"} sent to ${email}.`, meta: { recipient: email, week_start: weekStart, upcoming_count: upcoming.length, outstanding_count: outstanding.length, review_count: awaitingReview.length, provider: result.provider, message_id: result.messageId } });
      if (audit.error) auditFailures += 1;
    } catch (error) {
      failed += 1;
      await client.from("audit_logs").insert({ actor_user_id: null, actor_email: null, actor_role: "system", action: `${auditAction}_failed`, entity_type: "player", entity_id: playerId, summary: `Fixture email to ${email} failed.`, meta: { recipient: email, week_start: weekStart, error: error instanceof Error ? error.message : "Email failed." } });
    }
  }
  return NextResponse.json({ ok: true, sent, skipped, failed, ready, noEmail, alreadySent: alreadySent.size, totalPlayers: playerIds.length, auditFailures, weekStart, windowEnd });
}
