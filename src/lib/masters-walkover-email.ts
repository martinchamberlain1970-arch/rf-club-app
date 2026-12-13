import type { SupabaseClient } from "@supabase/supabase-js";
import { getWelcomeCandidate } from "@/lib/competition-welcome";
import { brandedEmail, escapeEmailHtml } from "@/lib/email-template";
import { fixtureEmailUrl } from "@/lib/fixture-email-links";
import { sendEmail } from "@/lib/mailer";

type EmailStatus = "accepted" | "no_email" | "failed";
export const WALKOVER_EMAIL_TEMPLATE_VERSION = "rack-scoring-v2";

export async function sendMastersWalkoverEmails(client: SupabaseClient, award: {
  matchId: string; winnerId: string; awarded: number; actorId: string; actorEmail: string;
  retry?: { awardId: string; playerIds: string[]; correctRackScoring?: boolean };
}) {
  const { data: match, error } = await client.from("matches").select("competition_id,status,winner_player_id,player1_id,player2_id").eq("id", award.matchId).maybeSingle();
  if (error || !match || match.status !== "complete" || match.winner_player_id !== award.winnerId || !match.player1_id || !match.player2_id || ![1, 3].includes(award.awarded)) {
    throw new Error("The recorded walkover could not be verified for email.");
  }
  const participants = [match.player1_id, match.player2_id] as string[];
  const entries = await client.from("competition_entries").select("id,player_id,fixture_access_token")
    .eq("competition_id", match.competition_id).eq("status", "approved").in("player_id", participants);
  if (entries.error) throw new Error(entries.error.message);
  const entryByPlayer = new Map((entries.data ?? []).map((entry) => [entry.player_id, entry]));
  const contacts = await Promise.allSettled(participants.map(async (playerId) => {
    const entry = entryByPlayer.get(playerId);
    return entry ? getWelcomeCandidate(client, entry.id, { allowRequesterFallback: false }) : null;
  }));
  const candidateFor = (playerId: string) => {
    const result = contacts[participants.indexOf(playerId)];
    return result?.status === "fulfilled" ? result.value : null;
  };
  const winnerName = candidateFor(award.winnerId)?.playerName || "The awarded winner";
  const points = award.awarded === 3 ? "The winner is credited with three racks and the opponent with none. Each awarded rack counts as one point in the table and towards rack difference." : "Neither player receives any league points.";
  const correction = award.awarded === 3 && award.retry?.correctRackScoring;
  const attemptId = award.retry ? `${correction ? "rack-scoring-correction" : "retry"}-${award.retry.awardId}` : crypto.randomUUID();
  const retryPlayerIds = award.retry?.playerIds;
  const recipients = retryPlayerIds ? participants.filter((id) => retryPlayerIds.includes(id)) : participants;

  const statuses = await Promise.all(recipients.map(async (playerId): Promise<EmailStatus> => {
    const candidate = candidateFor(playerId);
    const to = candidate?.email?.trim().toLowerCase();
    let status: EmailStatus = contacts[participants.indexOf(playerId)]?.status === "rejected" ? "failed" : "no_email";
    let messageId: string | undefined;
    let failure: string | undefined;
    if (candidate && to) {
      const won = playerId === award.winnerId;
      const subject = correction ? `Correction: walkover scoring — ${candidate.competitionName}` : `Walkover recorded: ${candidate.competitionName}`;
      const outcome = won
        ? `You were awarded a ${award.awarded}–0 walkover win.`
        : `Your opponent, ${winnerName}, was awarded a ${award.awarded}–0 walkover win.`;
      const token = entryByPlayer.get(playerId)?.fixture_access_token || candidate.fixtureAccessToken;
      const link = fixtureEmailUrl(award.matchId, !token, token);
      const stats = "This was a walkover, so no break statistics are recorded and neither player’s Elo changes.";
      const correctionNote = correction ? "Our earlier email incorrectly said the awarded racks did not count towards rack difference. The 3–0 result has not changed." : "";
      const text = `Hi ${candidate.firstName},\n\n${outcome}\n\nCompetition: ${candidate.competitionName}\n\n${correctionNote ? `${correctionNote}\n\n` : ""}${points}\n${stats}\n\nView fixture: ${link}\n\nRack & Frame Information · Replies are not monitored.`;
      const html = brandedEmail({
        eyebrow: "Fixture outcome", title: correction ? "Walkover scoring correction" : "Walkover recorded", intro: `Hi ${candidate.firstName}, ${outcome}`,
        bodyHtml: `<p><strong>${escapeEmailHtml(candidate.competitionName)}</strong></p>${correctionNote ? `<p>${escapeEmailHtml(correctionNote)}</p>` : ""}<p>${escapeEmailHtml(points)}</p><p>${escapeEmailHtml(stats)}</p>`,
        primaryButton: { label: "View fixture", url: link }, footerNote: "This is an automated Rack & Frame Information email. Replies are not monitored.",
      });
      try {
        const sent = await sendEmail({ to, subject, text, html, replyTo: null, idempotencyKey: `masters-walkover/${award.matchId}/${attemptId}/${playerId}`, retryRateLimit: true });
        messageId = sent.messageId;
        status = "accepted";
      } catch (error) {
        status = "failed";
        failure = error instanceof Error ? error.message : "Resend did not accept the email.";
      }
    }
    try {
      await client.from("audit_logs").insert({
        actor_user_id: award.actorId, actor_email: award.actorEmail, actor_role: "owner",
        action: `masters_walkover_email_${status}`, entity_type: "match", entity_id: award.matchId,
        summary: `Walkover notification: ${status}.`,
        meta: { player_id: playerId, recipient: to ?? null, message_id: messageId, provider: "Resend", error: failure, template_version: WALKOVER_EMAIL_TEMPLATE_VERSION, correction: Boolean(correction) },
      });
    } catch { /* An audit logging failure must not change the send outcome. */ }
    return status;
  }));
  return {
    accepted: statuses.filter((status) => status === "accepted").length,
    noEmail: statuses.filter((status) => status === "no_email").length,
    failed: statuses.filter((status) => status === "failed").length,
  };
}
