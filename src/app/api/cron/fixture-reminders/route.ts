import { NextRequest, NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { brandedEmail, escapeEmailHtml } from "@/lib/email-template";
import { buildLeagueFixtureAnchorMap, buildLeagueFixtureDeadlineExceptionMap, getLeagueFixtureDeadline, getLeagueFixtureEffectiveFinalDeadline } from "@/lib/league-deadline";
import { hasMailerConfig, sendEmail } from "@/lib/mailer";
import { sendPushToUserIds } from "@/lib/push-server";
import { fixtureEmailUrl, myFixturesUrl } from "@/lib/fixture-email-links";
import { isSundayLastChance } from "@/lib/fixture-last-chance";
import { isLegionMastersLeague } from "@/lib/legion-masters";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const cronSecret = process.env.CRON_SECRET;
// This project-wide Vercel credential is provisioned for the Sunday job only.
const legacyRemindersSecret = process.env.LEGACY_LEAGUE_CRON_SECRET;
const sundayReminderStartsAt = new Date("2026-12-20T00:00:00Z");
export const maxDuration = 120;
const DAY_MS = 24 * 60 * 60 * 1000;

type ReminderPhase = "overdue" | "final" | "sunday_last_chance";
type MatchRow = {
  id: string;
  competition_id: string;
  player1_id: string;
  player2_id: string;
  scheduled_for: string;
};

function formatDeadline(value: Date) {
  return value.toLocaleString("en-GB", {
    timeZone: "Europe/London",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function phaseAction(phase: ReminderPhase) {
  return `fixture_reminder_auto_${phase}`;
}

function phaseKey(matchId: string, phase: ReminderPhase, deadline?: string) {
  return `${matchId}:${phaseAction(phase)}${phase === "sunday_last_chance" ? `:${deadline ?? ""}` : ""}`;
}

function choosePhase(now: Date, match: MatchRow, competitionName: string, effectiveFinalDeadline?: Date | null): ReminderPhase | null {
  const originalDeadline = getLeagueFixtureDeadline(match.scheduled_for, competitionName);
  const finalDeadline = effectiveFinalDeadline ?? getLeagueFixtureEffectiveFinalDeadline(match.scheduled_for, competitionName);
  if (!originalDeadline || !finalDeadline || now >= finalDeadline) return null;
  if (now >= new Date(finalDeadline.getTime() - 7 * DAY_MS)) return "final";
  if (now > originalDeadline) return "overdue";
  return null;
}

async function sendFixtureReminder(
  client: SupabaseClient,
  match: MatchRow,
  competitionName: string,
  phase: ReminderPhase,
  originalDeadline: Date,
  finalDeadline: Date,
  alreadySentPlayerIds: Set<string>
) {
  const participantIds = [match.player1_id, match.player2_id];
  const [playersResult, entriesResult, linkedUsersResult] = await Promise.all([
    client.from("players").select("id,display_name,full_name").in("id", participantIds),
    client.from("competition_entries").select("id,player_id,public_signup_id,fixture_access_token").eq("competition_id", match.competition_id).eq("status", "approved").in("player_id", participantIds),
    client.from("app_users").select("id,linked_player_id,email").in("linked_player_id", participantIds),
  ]);
  if (playersResult.error || entriesResult.error || linkedUsersResult.error) {
    return { sent: 0, failed: 0, error: playersResult.error?.message ?? entriesResult.error?.message ?? linkedUsersResult.error?.message };
  }
  const entries = entriesResult.data ?? [];
  const signupIds = entries.map((entry) => entry.public_signup_id).filter(Boolean) as string[];
  const [signupResult, savedContactResult] = await Promise.all([
    signupIds.length
      ? client.from("public_competition_signups").select("id,email").in("id", signupIds)
      : Promise.resolve({ data: [], error: null }),
    entries.length
      ? client.from("competition_entry_contacts").select("competition_entry_id,email").in("competition_entry_id", entries.map((entry) => entry.id))
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (signupResult.error || savedContactResult.error) {
    return { sent: 0, failed: 0, error: signupResult.error?.message ?? savedContactResult.error?.message };
  }

  const playerById = new Map((playersResult.data ?? []).map((player) => [player.id, player]));
  const entryByPlayer = new Map(entries.map((entry) => [entry.player_id, entry]));
  const linkedUserByPlayer = new Map((linkedUsersResult.data ?? []).map((user) => [user.linked_player_id, user]));
  const signupById = new Map((signupResult.data ?? []).map((signup) => [signup.id, signup]));
  const savedByEntry = new Map((savedContactResult.data ?? []).map((contact) => [contact.competition_entry_id, contact]));
  const names = new Map(participantIds.map((playerId) => {
    const player = playerById.get(playerId);
    return [playerId, player?.full_name?.trim() || player?.display_name || "Player"];
  }));
  const lastChance = phase === "sunday_last_chance";
  const timingText = lastChance
    ? `Today is your last day to play this fixture. The playing window closes ${formatDeadline(finalDeadline)} (UK time).`
    : phase === "overdue"
    ? `The original fixture week, which ended ${formatDeadline(originalDeadline)}, has passed, but the fixture remains inside its permitted four-week playing window.`
    : `This is the final week for this fixture. The playing window closes ${formatDeadline(finalDeadline)}.`;
  const actionText = lastChance
    ? "Please play today and submit the result. If you can’t play, request a reschedule in the Club app today if a permitted date is available, or contact the organiser about an exception. A request is not an approved reschedule. Without a result or valid reschedule, the fixture can be voided with no points to either player."
    : phase === "final"
    ? "Please arrange and play the fixture now, or ensure an agreed reschedule is correctly requested in Rack & Frame. If no result or valid reschedule is recorded by the final playing deadline, the fixture will be voided and neither player will receive points."
    : `Please arrange the fixture and record the result in Rack & Frame. If you need to move it, submit a reschedule request in the app. The final playing deadline is ${formatDeadline(finalDeadline)}.`;

  let sent = 0;
  let failed = 0;
  for (const playerId of participantIds) {
    if (alreadySentPlayerIds.has(playerId)) continue;
    const playerName = names.get(playerId) || "Player";
    const opponentId = playerId === match.player1_id ? match.player2_id : match.player1_id;
    const opponentName = names.get(opponentId) || "your opponent";
    const entry = entryByPlayer.get(playerId);
    if (lastChance && participantIds.some((id) => !entryByPlayer.has(id))) continue;
    const signup = signupById.get(entry?.public_signup_id ?? "");
    const linkedUser = linkedUserByPlayer.get(playerId);
    const saved = savedByEntry.get(entry?.id ?? "");
    const email = saved?.email?.trim() || signup?.email?.trim() || linkedUser?.email?.trim() || null;
    if (!email) continue;
    const fixtureUrl = fixtureEmailUrl(match.id, Boolean(linkedUser), entry?.fixture_access_token);
    const subjectPrefix = lastChance ? "Masters fixture due today" : phase === "final" ? "Final fixture reminder" : "Outstanding fixture reminder";
    const subject = `${subjectPrefix}: ${playerName} vs ${opponentName}`;
    const text = `Hi ${playerName.split(/\s+/)[0]},\n\nThis is an automatic reminder about your ${competitionName} fixture against ${opponentName}.\n\n${timingText}\n\n${actionText}\n\nView your fixture: ${fixtureUrl}\n\nIf the link does not open, copy this address into your browser and sign in if prompted: ${myFixturesUrl}\n\nRack & Frame Club`;
    const html = brandedEmail({
      eyebrow: subjectPrefix,
      title: `${playerName} vs ${opponentName}`,
      intro: `Hi ${playerName.split(/\s+/)[0]}, this is an automatic reminder about your ${competitionName} fixture.`,
      bodyHtml: `<p style="margin:0 0 14px"><strong>${escapeEmailHtml(timingText)}</strong></p><p style="margin:0">${escapeEmailHtml(actionText)}</p><p style="margin:18px 0 0;font-size:13px">If the button does not open, copy this address into your browser and sign in if prompted:<br><a href="${myFixturesUrl}">${myFixturesUrl}</a></p>`,
      primaryButton: { label: "View fixture", url: fixtureUrl },
      footerNote: "This is an automated fixture reminder from Rack & Frame Club. Replies are not monitored.",
    });
    try {
      if (lastChance) await new Promise((resolve) => setTimeout(resolve, 650));
      const emailResult = await sendEmail({ to: email, subject, text, html, replyTo: null, retryRateLimit: lastChance,
        idempotencyKey: lastChance ? `fixture-last-chance/${match.id}/${playerId}/${finalDeadline.toISOString()}` : undefined });
      sent += 1;
      try {
        await client.from("audit_logs").insert({
          actor_user_id: null,
          actor_email: null,
          actor_role: "system",
          action: "fixture_reminder_recipient_sent",
          entity_type: "match",
          entity_id: match.id,
          summary: `Automatic ${phase} fixture reminder accepted for ${playerName}.`,
          meta: { player_id: playerId, phase, provider: emailResult.provider, message_id: emailResult.messageId, final_deadline: finalDeadline.toISOString() },
        });
      } catch {
        // The reminder was accepted by the provider; an audit failure must not reclassify it as an email failure.
      }
    } catch (error) {
      failed += 1;
      try {
        await client.from("audit_logs").insert({
          actor_user_id: null,
          actor_email: null,
          actor_role: "system",
          action: "fixture_reminder_recipient_failed",
          entity_type: "match",
          entity_id: match.id,
          summary: `Automatic ${phase} fixture reminder failed for ${playerName}.`,
          meta: { player_id: playerId, phase, error: error instanceof Error ? error.message : "Email failed.", final_deadline: finalDeadline.toISOString() },
        });
      } catch {
        // Preserve the original email failure count even if audit logging is unavailable.
      }
    }
  }

  const linkedUserIds = (linkedUsersResult.data ?? []).map((user) => user.id);
  if (!lastChance && linkedUserIds.length) {
    await sendPushToUserIds(client, linkedUserIds, {
      title: phase === "final" ? "Final fixture reminder" : "Fixture reminder",
      body: `${names.get(match.player1_id)} vs ${names.get(match.player2_id)} · ${competitionName}`,
      url: `/matches/${match.id}`,
      tag: `${phaseAction(phase)}-${match.id}`,
    });
  }
  return { sent, failed, error: null };
}

export async function GET(request: NextRequest) {
  const sundayOnly = request.nextUrl.searchParams.get("mode") === "sunday";
  const expectedSecret = sundayOnly ? cronSecret : legacyRemindersSecret;
  if (!expectedSecret || request.headers.get("authorization") !== `Bearer ${expectedSecret}`) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  if (!supabaseUrl || !serviceRoleKey || !hasMailerConfig()) return NextResponse.json({ error: "Server email is not configured." }, { status: 500 });
  const now = new Date();
  if (sundayOnly && now < sundayReminderStartsAt) {
    return NextResponse.json({ ok: true, sent: 0, reason: "The automatic Sunday send starts on 20 December 2026." });
  }
  const client = createClient(supabaseUrl, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const competitionsResult = await client.from("competitions").select("id,name").eq("competition_format", "league").neq("league_schedule_mode", "one_day").eq("is_archived", false).eq("is_completed", false);
  if (competitionsResult.error) return NextResponse.json({ error: competitionsResult.error.message }, { status: 400 });
  const competitions = new Map((competitionsResult.data ?? []).map((competition) => [competition.id as string, String(competition.name || "Rack & Frame competition")]));
  if (!competitions.size) return NextResponse.json({ ok: true, processed: [], sent: 0, failed: 0 });
  const matchesResult = await client.from("matches").select("id,competition_id,player1_id,player2_id,scheduled_for").in("competition_id", [...competitions.keys()]).eq("is_archived", false).in("status", ["pending", "in_progress"]);
  if (matchesResult.error) return NextResponse.json({ error: matchesResult.error.message }, { status: 400 });
  const matches = (matchesResult.data ?? []).filter((match) => match.player1_id && match.player2_id && match.player1_id !== match.player2_id && match.scheduled_for) as MatchRow[];
  if (!matches.length) return NextResponse.json({ ok: true, processed: [], sent: 0, failed: 0 });
  const matchIds = matches.map((match) => match.id);
  const [submissionResult, rescheduleResult, auditResult, exceptionResult] = await Promise.all([
    client.from("result_submissions").select("match_id").in("match_id", matchIds).in("status", ["pending", "approved"]),
    client.from("league_reschedule_requests").select("match_id,status,original_scheduled_for,created_at").in("match_id", matchIds).in("status", ["pending", "approved"]).order("created_at", { ascending: true }),
    client.from("audit_logs").select("entity_id,action,meta").eq("entity_type", "match").in("entity_id", matchIds).in("action", [phaseAction("overdue"), phaseAction("final"), "fixture_reminder_recipient_sent"]),
    client.from("league_fixture_deadline_exceptions").select("match_id,extended_until,is_active").in("match_id", matchIds).eq("is_active", true),
  ]);
  if (submissionResult.error || rescheduleResult.error || auditResult.error || exceptionResult.error) return NextResponse.json({ error: submissionResult.error?.message ?? rescheduleResult.error?.message ?? auditResult.error?.message ?? exceptionResult.error?.message }, { status: 400 });
  const protectedMatches = new Set([...(submissionResult.data ?? []).map((row) => row.match_id), ...(rescheduleResult.data ?? []).filter((row) => row.status === "pending").map((row) => row.match_id)]);
  const deadlineAnchorByMatch = buildLeagueFixtureAnchorMap((rescheduleResult.data ?? []).filter((row) => row.status === "approved"));
  const deadlineExceptionByMatch = buildLeagueFixtureDeadlineExceptionMap(exceptionResult.data ?? []);
  const legacySentActions = new Set((auditResult.data ?? [])
    .filter((row) => row.action === phaseAction("overdue") || row.action === phaseAction("final"))
    .map((row) => `${row.entity_id}:${row.action}`));
  const sentRecipientsByMatchPhase = new Map<string, Set<string>>();
  for (const row of auditResult.data ?? []) {
    if (row.action !== "fixture_reminder_recipient_sent") continue;
    const meta = row.meta as { player_id?: string; phase?: ReminderPhase; final_deadline?: string } | null;
    if (!meta?.player_id || !meta.phase) continue;
    const key = phaseKey(row.entity_id, meta.phase, meta.final_deadline);
    const recipients = sentRecipientsByMatchPhase.get(key) ?? new Set<string>();
    recipients.add(meta.player_id);
    sentRecipientsByMatchPhase.set(key, recipients);
  }
  const processed: Array<{ matchId: string; phase: ReminderPhase }> = [];
  let sent = 0;
  let failed = 0;

  for (const match of matches) {
    if (protectedMatches.has(match.id)) continue;
    const competitionName = competitions.get(match.competition_id);
    if (!competitionName) continue;
    const deadlineMatch = { ...match, scheduled_for: deadlineAnchorByMatch.get(match.id) ?? match.scheduled_for };
    const exceptionUntil = deadlineExceptionByMatch.get(match.id) ?? null;
    const finalDeadline = getLeagueFixtureEffectiveFinalDeadline(deadlineMatch.scheduled_for, competitionName, exceptionUntil);
    const phase = sundayOnly
      ? isLegionMastersLeague(competitionName) && finalDeadline && isSundayLastChance(now, finalDeadline) ? "sunday_last_chance" : null
      : choosePhase(now, deadlineMatch, competitionName, finalDeadline);
    if (!phase) continue;
    const reminderKey = phaseKey(match.id, phase, finalDeadline?.toISOString());
    const alreadySentPlayerIds = sentRecipientsByMatchPhase.get(reminderKey) ?? new Set<string>();
    // Old audit rows did not identify recipients. Preserve their de-duplication behaviour;
    // new rows retry only the player whose delivery was missing or failed.
    if (legacySentActions.has(reminderKey) && alreadySentPlayerIds.size === 0) continue;
    if (alreadySentPlayerIds.has(match.player1_id) && alreadySentPlayerIds.has(match.player2_id)) continue;
    const originalDeadline = getLeagueFixtureDeadline(deadlineMatch.scheduled_for, competitionName);
    if (!originalDeadline || !finalDeadline) continue;
    const result = await sendFixtureReminder(client, match, competitionName, phase, originalDeadline, finalDeadline, alreadySentPlayerIds);
    sent += result.sent;
    failed += result.failed;
    if (result.sent > 0) {
      await client.from("audit_logs").insert({
        actor_user_id: null,
        actor_email: null,
        actor_role: "system",
        action: phaseAction(phase),
        entity_type: "match",
        entity_id: match.id,
        summary: `Automatic ${phase} fixture reminder sent to ${result.sent} player${result.sent === 1 ? "" : "s"}.`,
        meta: { competition_id: match.competition_id, phase, sent: result.sent, failed: result.failed, final_deadline: finalDeadline.toISOString() },
      });
      processed.push({ matchId: match.id, phase });
    }
  }
  return NextResponse.json({ ok: true, processed, sent, failed });
}
