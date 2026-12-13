"use client";

import Link from "next/link";
import { Suspense, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import RequireAuth from "@/components/RequireAuth";
import ScreenHeader from "@/components/ScreenHeader";
import useAdminStatus from "@/components/useAdminStatus";
import { logAudit } from "@/lib/audit";
import { buildLeagueFixtureAnchorMap, buildLeagueFixtureDeadlineExceptionMap, getLeagueFixtureDeadline, getLeagueFixtureEffectiveFinalDeadline, getLeagueFixturePlayingCutoff, getLeagueFixtureWalkoverReviewUntil, hasLeagueFixtureTransitionGrace } from "@/lib/league-deadline";
import { resultSubmittedRescheduleNote } from "@/lib/reschedule-result-guard";
import { supabase } from "@/lib/supabase";
import { isSundayLastChance } from "@/lib/fixture-last-chance";
import { isLegionMastersLeague } from "@/lib/legion-masters";
import { outstandingFixtureWeekBounds, outstandingFixtureWeekBucket } from "@/lib/outstanding-fixture-weeks";
import PlayingExceptionForm from "@/components/PlayingExceptionForm";
import { walkoverReturnNotice } from "@/lib/walkover-return";

type CompetitionRow = {
  id: string;
  name: string;
  sport_type: string;
  competition_format: string;
  is_archived: boolean;
  is_completed: boolean;
  league_schedule_mode: string | null;
};

type MatchRow = {
  id: string;
  competition_id: string;
  player1_id: string | null;
  player2_id: string | null;
  scheduled_for: string | null;
  status: "pending" | "in_progress" | "complete" | "bye";
  round_no: number | null;
  match_no: number | null;
};

type PlayerRow = { id: string; display_name: string; full_name: string | null };
type RescheduleRow = {
  id: string;
  match_id: string;
  competition_id: string;
  requester_player_id: string | null;
  original_scheduled_for: string;
  requested_scheduled_for: string;
  status: "pending" | "approved" | "rejected";
  note: string | null;
  reviewed_at: string | null;
  created_at: string;
};

type FixtureContact = { playerId: string; name: string; email: string | null; phone: string | null };
type DeadlineExceptionRow = { match_id: string; extended_until: string; reason: string; is_active: boolean };
type FixtureFilter = "all" | "previous" | "current" | "next" | "decision_due" | "overdue_unarranged" | "awaiting_reschedule" | "rescheduled" | "rescheduled_overdue";

type OutstandingFixture = {
  match: MatchRow;
  competition: CompetitionRow;
  playerOne: string;
  playerTwo: string;
  deadline: Date;
  playCutoff: Date;
  awardAt: Date;
  reschedule: RescheduleRow | null;
  overdue: boolean;
  decisionDue: boolean;
  pendingWalkover: boolean;
  graceApplied: boolean;
  deadlineException: DeadlineExceptionRow | null;
  playingWeek: string;
  weekBucket: ReturnType<typeof outstandingFixtureWeekBucket>;
  needsFollowUp: boolean;
};

function displayDate(value: string | null) {
  if (!value) return "Date not set";
  return new Date(`${value.slice(0, 10)}T12:00:00`).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function displayDeadline(value: Date) {
  return value.toLocaleString("en-GB", {
    timeZone: "Europe/London",
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function whatsappNumber(value: string) {
  const digits = value.replace(/\D/g, "");
  if (digits.startsWith("00")) return digits.slice(2);
  if (digits.startsWith("0")) return `44${digits.slice(1)}`;
  return digits;
}

export default function OutstandingFixturesPage() {
  return <Suspense fallback={<p className="p-6 text-slate-600">Loading outstanding fixtures…</p>}><OutstandingFixturesEntry /></Suspense>;
}

function OutstandingFixturesEntry() {
  const params = useSearchParams();
  const initialStatus = params.get("status") === "decision_due" ? "decision_due" : "all";
  return <OutstandingFixtures key={params.toString()} initialStatus={initialStatus} initialNotice={walkoverReturnNotice(params)} />;
}

function OutstandingFixtures({ initialStatus, initialNotice }: { initialStatus: "all" | "decision_due"; initialNotice: string | null }) {
  const admin = useAdminStatus();
  const canManage = admin.isAdmin || admin.isSuper;
  const [competitions, setCompetitions] = useState<CompetitionRow[]>([]);
  const [walkoverMatchIds, setWalkoverMatchIds] = useState<Set<string>>(new Set());
  const [matches, setMatches] = useState<MatchRow[]>([]);
  const [players, setPlayers] = useState<PlayerRow[]>([]);
  const [reschedules, setReschedules] = useState<RescheduleRow[]>([]);
  const [submittedMatchIds, setSubmittedMatchIds] = useState<Set<string>>(new Set());
  const [deadlineExceptions, setDeadlineExceptions] = useState<DeadlineExceptionRow[]>([]);
  const [competitionFilter, setCompetitionFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState<FixtureFilter>(initialStatus);
  const [contactsByMatch, setContactsByMatch] = useState<Record<string, FixtureContact[]>>({});
  const [contactLoadingId, setContactLoadingId] = useState<string | null>(null);
  const [reminderBusyId, setReminderBusyId] = useState<string | null>(null);
  const [rescheduleBusyId, setRescheduleBusyId] = useState<string | null>(null);
  const [decisionBusyId, setDecisionBusyId] = useState<string | null>(null);
  const [exceptionFixture, setExceptionFixture] = useState<OutstandingFixture | null>(null);
  const [exceptionBusy, setExceptionBusy] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [notice, setNotice] = useState<string | null>(initialNotice);
  const [catchUpBusy, setCatchUpBusy] = useState(false);
  const [catchUpPreview, setCatchUpPreview] = useState<{ ready: number; noEmail: number; alreadySent: number; totalPlayers: number } | null>(null);
  const [announcementPreview, setAnnouncementPreview] = useState<typeof catchUpPreview>(null);
  const showCatchUp = admin.isSuper && Date.now() >= Date.parse("2026-12-08T00:00:00Z") && Date.now() < Date.parse("2026-12-14T00:00:00Z");

  async function runMastersCatchUp(action: "preview" | "send", announcement = false) {
    const label = announcement ? "Masters fixture procedure email" : "Masters catch-up";
    setCatchUpBusy(true);
    setNotice(null);
    try {
      const token = (await supabase?.auth.getSession())?.data.session?.access_token;
      if (!token) throw new Error("Please sign in again.");
      const response = await fetch("/api/cron/fixture-digests", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...(announcement ? { campaign: "masters_walkover_instructions_20261213" } : {}) }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || `${label} could not be prepared.`);
      const setPreview = announcement ? setAnnouncementPreview : setCatchUpPreview;
      if (action === "preview") setPreview(result);
      else {
        setPreview(null);
        setNotice(`${label}: ${result.sent} accepted by Resend, ${result.alreadySent} previously sent, ${result.noEmail} without an email, ${result.failed} failed.${result.auditFailures ? ` Audit logging failed for ${result.auditFailures}; check Resend before trying again.` : ""}`);
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : `${label} could not be processed.`);
    } finally {
      setCatchUpBusy(false);
    }
  }
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (admin.loading || !canManage) return;
    let cancelled = false;
    const load = async () => {
      const client = supabase;
      if (!client) {
        setError("Supabase is not configured.");
        setLoading(false);
        return;
      }
      setLoading(true);
      const [competitionRes, matchRes, playerRes, rescheduleRes, submissionRes, exceptionRes, walkoverRes] = await Promise.all([
        client.from("competitions").select("id,name,sport_type,competition_format,is_archived,is_completed,league_schedule_mode").eq("competition_format", "league").eq("is_archived", false).eq("is_completed", false).neq("league_schedule_mode", "one_day"),
        client.from("matches").select("id,competition_id,player1_id,player2_id,scheduled_for,status,round_no,match_no").eq("is_archived", false).in("status", ["pending", "in_progress"]),
        client.from("players").select("id,display_name,full_name").eq("is_archived", false),
        client.from("league_reschedule_requests").select("id,match_id,competition_id,requester_player_id,original_scheduled_for,requested_scheduled_for,status,note,reviewed_at,created_at").order("created_at", { ascending: true }),
        client.from("result_submissions").select("match_id").in("status", ["pending", "approved"]),
        client.from("league_fixture_deadline_exceptions").select("match_id,extended_until,reason,is_active").eq("is_active", true),
        client.from("masters_walkover_requests").select("match_id").eq("status", "pending"),
      ]);
      if (cancelled) return;
      const firstError = competitionRes.error || matchRes.error || playerRes.error || rescheduleRes.error || submissionRes.error || exceptionRes.error || walkoverRes.error;
      if (firstError) {
        setError(firstError.message || "Outstanding fixtures could not be loaded.");
      } else {
        setCompetitions((competitionRes.data ?? []) as CompetitionRow[]);
        setMatches((matchRes.data ?? []) as MatchRow[]);
        setPlayers((playerRes.data ?? []) as PlayerRow[]);
        setReschedules((rescheduleRes.data ?? []) as RescheduleRow[]);
        setSubmittedMatchIds(new Set((submissionRes.data ?? []).map((row) => String(row.match_id))));
        setDeadlineExceptions((exceptionRes.data ?? []) as DeadlineExceptionRow[]);
        setWalkoverMatchIds(new Set((walkoverRes.data ?? []).map((row) => String(row.match_id))));
        setError(null);
      }
      setLoading(false);
    };
    const timer = window.setTimeout(() => void load(), 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [admin.loading, canManage, refreshKey]);

  const competitionById = useMemo(() => new Map(competitions.map((competition) => [competition.id, competition])), [competitions]);
  const playerNameById = useMemo(() => new Map(players.map((player) => [player.id, player.full_name?.trim() || player.display_name])), [players]);
  const latestRescheduleByMatch = useMemo(() => {
    const map = new Map<string, RescheduleRow>();
    for (const request of reschedules) {
      if (request.status === "pending" || (request.status === "approved" && map.get(request.match_id)?.status !== "pending")) map.set(request.match_id, request);
    }
    return map;
  }, [reschedules]);
  const rescheduleHistoryByMatch = useMemo(() => {
    const map = new Map<string, RescheduleRow[]>();
    for (const request of reschedules) {
      const history = map.get(request.match_id) ?? [];
      history.push(request);
      map.set(request.match_id, history);
    }
    return map;
  }, [reschedules]);
  const deadlineAnchorByMatch = useMemo(
    () => buildLeagueFixtureAnchorMap(reschedules.filter((request) => request.status === "approved")),
    [reschedules]
  );
  const approvedPlayingWeekByMatch = useMemo(() => {
    const weeks = new Map<string, string>();
    for (const request of reschedules) {
      if (request.status === "approved") weeks.set(request.match_id, request.requested_scheduled_for);
    }
    return weeks;
  }, [reschedules]);
  const deadlineExceptionByMatch = useMemo(() => buildLeagueFixtureDeadlineExceptionMap(deadlineExceptions), [deadlineExceptions]);
  const deadlineExceptionRowByMatch = useMemo(() => new Map(deadlineExceptions.map((row) => [row.match_id, row])), [deadlineExceptions]);

  const { current: currentWeek, next: nextWeek, afterNext } = outstandingFixtureWeekBounds(new Date());
  const fixtures = useMemo(() => {
    const now = new Date();
    const bounds = { current: currentWeek, next: nextWeek, afterNext };
    return matches.flatMap((match): OutstandingFixture[] => {
      const competition = competitionById.get(match.competition_id);
      if (!competition || competition.is_archived || submittedMatchIds.has(match.id)) return [];
      if (!match.player1_id || !match.player2_id || match.player1_id === match.player2_id || !match.scheduled_for) return [];
      const deadlineScheduledFor = deadlineAnchorByMatch.get(match.id) ?? match.scheduled_for;
      const originalDeadline = getLeagueFixtureDeadline(deadlineScheduledFor, competition.name);
      const exceptionUntil = deadlineExceptionByMatch.get(match.id) ?? null;
      const deadline = getLeagueFixtureEffectiveFinalDeadline(deadlineScheduledFor, competition.name, exceptionUntil);
      const awardAt = getLeagueFixtureWalkoverReviewUntil(deadlineScheduledFor, competition.name, exceptionUntil);
      if (!originalDeadline || !deadline || !awardAt) return [];
      const playCutoff = getLeagueFixturePlayingCutoff(deadline, competition.name);
      const reschedule = latestRescheduleByMatch.get(match.id) ?? null;
      const overdue = deadline.getTime() < now.getTime();
      const approvedPlayingWeek = approvedPlayingWeekByMatch.get(match.id);
      return [{
        match,
        competition,
        playerOne: playerNameById.get(match.player1_id) ?? "Unknown player",
        playerTwo: playerNameById.get(match.player2_id) ?? "Unknown player",
        deadline, playCutoff,
        awardAt,
        reschedule,
        overdue,
        decisionDue: awardAt.getTime() < now.getTime() && reschedule?.status !== "pending" && !walkoverMatchIds.has(match.id),
        pendingWalkover: walkoverMatchIds.has(match.id),
        graceApplied: hasLeagueFixtureTransitionGrace(deadlineScheduledFor, competition.name),
        deadlineException: deadlineExceptionRowByMatch.get(match.id) ?? null,
        playingWeek: approvedPlayingWeek || deadlineScheduledFor,
        weekBucket: outstandingFixtureWeekBucket(deadlineScheduledFor, approvedPlayingWeek, bounds),
        needsFollowUp: originalDeadline < now || Boolean(reschedule),
      }];
    }).sort((a, b) => a.deadline.getTime() - b.deadline.getTime() || a.competition.name.localeCompare(b.competition.name));
  }, [afterNext, approvedPlayingWeekByMatch, competitionById, currentWeek, deadlineAnchorByMatch, deadlineExceptionByMatch, deadlineExceptionRowByMatch, latestRescheduleByMatch, matches, nextWeek, playerNameById, submittedMatchIds, walkoverMatchIds]);

  const outstanding = fixtures.filter((fixture) => fixture.needsFollowUp);
  const competitionFixtures = fixtures.filter((fixture) => competitionFilter === "all" || fixture.competition.id === competitionFilter);
  const visibleFixtures = competitionFixtures.filter((fixture) => {
    if (statusFilter === "previous" || statusFilter === "current" || statusFilter === "next") return fixture.weekBucket === statusFilter;
    if (statusFilter === "all") return fixture.weekBucket === "previous" || fixture.weekBucket === "current";
    if (statusFilter === "decision_due" && !fixture.decisionDue) return false;
    if (statusFilter === "overdue_unarranged" && (!fixture.overdue || fixture.reschedule)) return false;
    if (statusFilter === "awaiting_reschedule" && fixture.reschedule?.status !== "pending") return false;
    if (statusFilter === "rescheduled" && fixture.reschedule?.status !== "approved") return false;
    if (statusFilter === "rescheduled_overdue" && (!fixture.overdue || fixture.reschedule?.status !== "approved")) return false;
    return true;
  });
  const listedCompetitions = [...competitions].sort((a, b) => a.name.localeCompare(b.name));
  const overdueUnarrangedCount = competitionFixtures.filter((fixture) => fixture.overdue && !fixture.reschedule).length;
  const decisionDueCount = competitionFixtures.filter((fixture) => fixture.decisionDue).length;
  const awaitingRescheduleCount = competitionFixtures.filter((fixture) => fixture.reschedule?.status === "pending").length;
  const rescheduledCount = competitionFixtures.filter((fixture) => fixture.reschedule?.status === "approved").length;
  const weekTiles = [
    { key: "previous", title: "Previous weeks", detail: "Still to play from earlier weeks" },
    { key: "current", title: "This week", detail: `Week beginning ${displayDate(currentWeek)}` },
    { key: "next", title: "Next week", detail: `Week beginning ${displayDate(nextWeek)}` },
  ] as const;
  const appOrigin = typeof window === "undefined" ? "https://rf-club-app.vercel.app" : window.location.origin;

  const shareOutstandingFixtures = (sport: "pool" | "snooker") => {
    const sportFixtures = outstanding.filter((fixture) =>
      sport === "snooker" ? fixture.competition.sport_type === "snooker" : fixture.competition.sport_type !== "snooker"
    );
    if (!sportFixtures.length) {
      setNotice(`There are no outstanding ${sport} fixtures to share.`);
      return;
    }
    const heading = `Rack & Frame — outstanding ${sport === "snooker" ? "snooker" : "pool"} fixtures`;
    const fixtureLines = sportFixtures.flatMap((fixture) => [
      `• ${fixture.playerOne} vs ${fixture.playerTwo} (${fixture.competition.name})`,
      ...(fixture.playCutoff < fixture.deadline ? [`  Finish playing by: ${displayDeadline(fixture.playCutoff)}`] : []),
      `  Submit a result or reschedule request by: ${displayDeadline(fixture.deadline)}`,
      ...(fixture.graceApplied ? ["  Exceptional grace period applies until Sunday 22 November at 10:30pm."] : []),
      `  The organiser may void an unresolved fixture with no points after ${displayDeadline(fixture.awardAt)}. If you’ve already played, you can submit the result until the fixture is closed.`,
    ]);
    const text = [
      heading,
      "",
      ...fixtureLines,
      "",
      "Both players should arrange the match and ensure either the result or a valid reschedule is recorded before the deadline.",
      "",
      `Live list: ${appOrigin}/fixtures/outstanding`,
    ].join("\n");
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener,noreferrer");
  };

  const loadContacts = async (matchId: string) => {
    if (contactsByMatch[matchId]) {
      setContactsByMatch((current) => {
        const next = { ...current };
        delete next[matchId];
        return next;
      });
      return;
    }
    const client = supabase;
    if (!client) return;
    setContactLoadingId(matchId);
    const sessionResult = await client.auth.getSession();
    const token = sessionResult.data.session?.access_token;
    const response = await fetch(`/api/matches/${encodeURIComponent(matchId)}/contacts`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    const body = await response.json().catch(() => ({}));
    setContactLoadingId(null);
    if (!response.ok) {
      setNotice(body.error || "Player contact details could not be loaded.");
      return;
    }
    setContactsByMatch((current) => ({ ...current, [matchId]: (body.contacts ?? []) as FixtureContact[] }));
  };

  const sendEmailReminders = async (matchId: string, lastChanceOnly = false) => {
    const client = supabase;
    if (!client) return;
    setReminderBusyId(matchId);
    const sessionResult = await client.auth.getSession();
    const token = sessionResult.data.session?.access_token;
    const response = await fetch("/api/admin/fixture-reminders", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ matchId, lastChanceOnly }),
    });
    const body = await response.json().catch(() => ({}));
    setReminderBusyId(null);
    if (!response.ok) {
      setNotice(body.error || "Fixture reminders could not be sent.");
      return;
    }
    const sent = Array.isArray(body.sent) ? body.sent.join(" and ") : "the available players";
    const missing = Array.isArray(body.missing) && body.missing.length ? ` No email address was available for ${body.missing.join(" and ")}.` : "";
    const failed = Array.isArray(body.failed) && body.failed.length ? ` Delivery failed for ${body.failed.join(" and ")}.` : "";
    setNotice(`Reminder sent to ${sent}.${missing}${failed}`);
  };

  const voidExpiredFixture = async (fixture: OutstandingFixture) => {
    const client = supabase;
    if (!client || !canManage) return;
    const confirmed = window.confirm("Void this overdue fixture with no points to either player? Both players will be emailed the confirmed outcome where an email address is held.");
    if (!confirmed) return;
    setDecisionBusyId(fixture.match.id);
    const sessionResult = await client.auth.getSession();
    const token = sessionResult.data.session?.access_token;
    const response = await fetch("/api/admin/fixture-deadline-decisions", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ matchId: fixture.match.id }),
    });
    const body = await response.json().catch(() => ({}));
    setDecisionBusyId(null);
    if (!response.ok) {
      setNotice(body.error || "The deadline decision could not be saved.");
      return;
    }
    const sentCount = Array.isArray(body.emailResults) ? body.emailResults.filter((result: { status?: string }) => result.status === "sent").length : 0;
    setNotice(`The fixture has been voided with no points awarded. Outcome email${sentCount === 1 ? "" : "s"} sent to ${sentCount} player${sentCount === 1 ? "" : "s"}.`);
    setRefreshKey((value) => value + 1);
  };

  const reviewReschedule = async (fixture: OutstandingFixture, decision: "approved" | "rejected") => {
    const client = supabase;
    const request = fixture.reschedule;
    if (!client || !admin.isSuper || !admin.userId || !request || request.status !== "pending") return;
    setRescheduleBusyId(request.id);
    if (decision === "approved") {
      const submissionResult = await client.from("result_submissions").select("id").eq("match_id", fixture.match.id).in("status", ["pending", "approved"]).limit(1).maybeSingle();
      if (submissionResult.error) {
        setRescheduleBusyId(null);
        setNotice(submissionResult.error.message);
        return;
      }
      if (submissionResult.data || fixture.match.status === "complete") {
        const closeResult = await client.from("league_reschedule_requests").update({ status: "rejected", reviewed_by_user_id: admin.userId, reviewed_at: new Date().toISOString(), note: resultSubmittedRescheduleNote(request.note) }).eq("id", request.id).eq("status", "pending");
        setRescheduleBusyId(null);
        if (closeResult.error) {
          setNotice(closeResult.error.message);
          return;
        }
        setNotice("A result has already been submitted, so it has been preserved and the reschedule request was closed.");
        setRefreshKey((value) => value + 1);
        return;
      }
      const frameResult = await client.from("frames").delete().eq("match_id", fixture.match.id);
      if (frameResult.error) {
        setRescheduleBusyId(null);
        setNotice(frameResult.error.message);
        return;
      }
      const submissionUpdate = await client.from("result_submissions").update({ status: "rejected", reviewed_by_user_id: admin.userId, reviewed_at: new Date().toISOString(), note: "Fixture rescheduled by Super User." }).eq("match_id", fixture.match.id).neq("status", "rejected");
      const matchUpdate = await client.from("matches").update({ status: "pending", winner_player_id: null }).eq("id", fixture.match.id);
      if (submissionUpdate.error || matchUpdate.error) {
        setRescheduleBusyId(null);
        setNotice(submissionUpdate.error?.message || matchUpdate.error?.message || "The fixture could not be rescheduled.");
        return;
      }
    }
    const requestUpdate = await client.from("league_reschedule_requests").update({ status: decision, reviewed_by_user_id: admin.userId, reviewed_at: new Date().toISOString() }).eq("id", request.id).eq("status", "pending");
    setRescheduleBusyId(null);
    if (requestUpdate.error) {
      setNotice(requestUpdate.error.message);
      return;
    }
    await logAudit(`league_reschedule_${decision}`, { entityType: "match", entityId: fixture.match.id, summary: `Fixture reschedule request ${decision} from the outstanding-fixtures workflow.`, meta: { competitionId: request.competition_id, originalScheduledFor: request.original_scheduled_for, requestedScheduledFor: request.requested_scheduled_for } });
    setNotice(decision === "approved" ? "Reschedule approved. The fixture now appears in the players’ revised game week." : "Reschedule request rejected.");
    setRefreshKey((value) => value + 1);
  };

  const removeDeadlineException = async (fixture: OutstandingFixture) => {
    const client = supabase;
    if (!client || !fixture.deadlineException || !window.confirm("Remove this exceptional deadline and restore the standard deadline?")) return;
    setExceptionBusy(true);
    const sessionResult = await client.auth.getSession();
    const token = sessionResult.data.session?.access_token;
    const response = await fetch(`/api/admin/fixture-deadline-exceptions?matchId=${encodeURIComponent(fixture.match.id)}`, { method: "DELETE", headers: token ? { Authorization: `Bearer ${token}` } : {} });
    const body = await response.json().catch(() => ({}));
    setExceptionBusy(false);
    if (!response.ok) {
      setNotice(body.error || "The deadline exception could not be removed.");
      return;
    }
    setNotice("The exceptional deadline has been removed. Normal fixture rules apply again.");
    setRefreshKey((value) => value + 1);
  };

  return (
    <main className="min-h-screen bg-slate-100 p-3 sm:p-6">
      <div className="mx-auto max-w-6xl space-y-4">
        <RequireAuth>
          <ScreenHeader
            title="Outstanding Fixtures"
            eyebrow="Club Manager"
            subtitle="One workflow for late fixtures, reschedule requests, approved moves, reminders and final deadline decisions. Fixtures with a submitted result awaiting review stay in Results & Approvals."
            actions={<Link href="/fixtures/outstanding" className="rounded-xl border border-teal-700 bg-teal-700 px-3 py-2 text-sm font-bold text-white hover:bg-teal-800">Public view</Link>}
          />

          {notice && canManage ? <section role="status" className="flex items-start justify-between gap-3 rounded-2xl border border-sky-200 bg-sky-50 p-4 text-sky-950 shadow-sm"><p>{notice}</p><button type="button" onClick={() => setNotice(null)} className="font-bold">Close</button></section> : null}

          {exceptionFixture ? <section className="rounded-2xl border-2 border-indigo-300 bg-indigo-50 p-5 shadow-sm">
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-indigo-700">Exceptional playing deadline</p>
            <h2 className="mt-1 text-xl font-black text-slate-950">{exceptionFixture.playerOne} vs {exceptionFixture.playerTwo}</h2>
            <p className="mt-1 text-sm text-slate-700">Use this only where illness, access, travel or another exceptional circumstance means the normal window is unsuitable. The fixture won’t be ready for a void decision until the revised deadline passes.</p>
            <PlayingExceptionForm key={exceptionFixture.match.id} matchId={exceptionFixture.match.id} onSaved={() => {
              setNotice(`Playing exception saved for ${exceptionFixture.playerOne} vs ${exceptionFixture.playerTwo}. The revised deadline is shown on the fixture.`);
              setExceptionFixture(null);
              setRefreshKey((value) => value + 1);
            }} onCancel={() => setExceptionFixture(null)} />
          </section> : null}

          {!admin.loading && !canManage ? (
            <section className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-rose-900">Club Manager access only.</section>
          ) : null}

          {canManage ? (
            <>
              {showCatchUp && Date.now() >= Date.parse("2026-12-13T00:00:00Z") ? <section className="rounded-2xl border border-sky-300 bg-sky-50 p-4">
                <h2 className="font-bold text-sky-950">Masters fixture procedure email</h2>
                <p className="mt-1 text-sm text-sky-900">One-off instructions on claiming, forfeiting and rescheduling for current Masters Pool and Snooker players. This does not change any fixture.</p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button type="button" disabled={catchUpBusy} onClick={() => void runMastersCatchUp("preview", true)} className="rounded-lg border border-sky-400 bg-white px-3 py-2 text-sm font-bold text-sky-950">Preview fixture procedure recipients</button>
                  {announcementPreview ? <><p className="text-sm text-sky-950">{announcementPreview.ready} unique emails ready for {announcementPreview.totalPlayers} players · {announcementPreview.noEmail} without an email · {announcementPreview.alreadySent} previously sent</p>
                    <button type="button" disabled={catchUpBusy || announcementPreview.ready === 0} onClick={() => void runMastersCatchUp("send", true)} className="rounded-lg bg-sky-800 px-3 py-2 text-sm font-bold text-white disabled:opacity-50">Send Masters fixture procedure email</button>
                  </> : null}
                </div>
              </section> : null}
              {showCatchUp ? <section className="rounded-2xl border border-sky-300 bg-sky-50 p-4">
                <h2 className="font-bold text-sky-950">One-off Masters catch-up email</h2>
                <p className="mt-1 text-sm text-sky-900">Personal fixture updates for current Pool and Snooker entrants. Sunday 13 December is a catch-up target; fixture deadlines are unchanged.</p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button type="button" disabled={catchUpBusy} onClick={() => void runMastersCatchUp("preview")} className="rounded-lg border border-sky-400 bg-white px-3 py-2 text-sm font-bold text-sky-950">Preview catch-up recipients</button>
                  {catchUpPreview ? <><p className="text-sm text-sky-950">{catchUpPreview.ready} ready of {catchUpPreview.totalPlayers} players · {catchUpPreview.noEmail} without an email · {catchUpPreview.alreadySent} previously sent</p>
                    <button type="button" disabled={catchUpBusy || catchUpPreview.ready === 0} onClick={() => void runMastersCatchUp("send")} className="rounded-lg bg-sky-800 px-3 py-2 text-sm font-bold text-white disabled:opacity-50">Send one-off Masters catch-up email</button>
                  </> : null}
                </div>
              </section> : null}
              {!loading && !error ? <>
                <section className="space-y-2" aria-labelledby="fixture-weeks-heading">
                  <h2 id="fixture-weeks-heading" className="font-bold text-slate-950">Still to play, by week</h2>
                  <p className="text-sm text-slate-600">Approved moves count in the new playing week. A pending request doesn’t move a fixture.</p>
                  <div className="grid gap-3 sm:grid-cols-3">
                    {weekTiles.map((tile) => (
                      <button key={tile.key} type="button" aria-pressed={statusFilter === tile.key} onClick={() => setStatusFilter(tile.key)} className={`rounded-2xl border p-4 text-left shadow-sm transition hover:border-teal-500 ${statusFilter === tile.key ? "border-teal-600 bg-teal-50 ring-1 ring-teal-600" : "border-slate-200 bg-white"}`}>
                        <span className="block text-sm font-bold text-slate-900">{tile.title}</span>
                        <span className="mt-1 block text-3xl font-black text-slate-950">{competitionFixtures.filter((fixture) => fixture.weekBucket === tile.key).length}</span>
                        <span className="mt-1 block text-xs text-slate-600">{tile.detail}</span>
                      </button>
                    ))}
                  </div>
                </section>
                <section className="space-y-2" aria-labelledby="fixture-workflow-heading">
                  <h2 id="fixture-workflow-heading" className="font-bold text-slate-950">Status and decisions</h2>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <button type="button" aria-pressed={statusFilter === "decision_due"} onClick={() => setStatusFilter("decision_due")} className="rounded-2xl border border-red-300 bg-red-50 p-4 text-left shadow-sm"><p className="text-xs font-bold uppercase tracking-[0.16em] text-red-700">Ready to review for void</p><p className="mt-1 text-3xl font-black text-red-950">{decisionDueCount}</p><p className="mt-1 text-xs font-semibold text-red-800">Final deadline passed · no pending request</p></button>
                    <button type="button" aria-pressed={statusFilter === "overdue_unarranged"} onClick={() => setStatusFilter("overdue_unarranged")} className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-left shadow-sm"><p className="text-xs font-bold uppercase tracking-[0.16em] text-rose-700">Overdue · no move agreed</p><p className="mt-1 text-3xl font-black text-rose-950">{overdueUnarrangedCount}</p></button>
                    <button type="button" aria-pressed={statusFilter === "awaiting_reschedule"} onClick={() => setStatusFilter("awaiting_reschedule")} className="rounded-2xl border border-violet-200 bg-violet-50 p-4 text-left shadow-sm"><p className="text-xs font-bold uppercase tracking-[0.16em] text-violet-700">Move awaiting approval</p><p className="mt-1 text-3xl font-black text-violet-950">{awaitingRescheduleCount}</p></button>
                    <button type="button" aria-pressed={statusFilter === "rescheduled"} onClick={() => setStatusFilter("rescheduled")} className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-left shadow-sm"><p className="text-xs font-bold uppercase tracking-[0.16em] text-amber-700">Rescheduled</p><p className="mt-1 text-3xl font-black text-amber-950">{rescheduledCount}</p></button>
                  </div>
                </section>
              </> : null}

              <section className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 shadow-sm">
                <p className="text-xs font-bold uppercase tracking-[0.16em] text-emerald-800">Share outstanding fixtures</p>
                <p className="mt-1 text-sm text-emerald-950">Each WhatsApp summary includes the submission deadline and the earlier playing cut-off where it applies.</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" onClick={() => shareOutstandingFixtures("pool")} className="rounded-xl bg-[#25D366] px-4 py-2 text-sm font-bold text-white hover:bg-[#1faf54]">Share Pool on WhatsApp ({outstanding.filter((fixture) => fixture.competition.sport_type !== "snooker").length})</button>
                  <button type="button" onClick={() => shareOutstandingFixtures("snooker")} className="rounded-xl bg-[#25D366] px-4 py-2 text-sm font-bold text-white hover:bg-[#1faf54]">Share Snooker on WhatsApp ({outstanding.filter((fixture) => fixture.competition.sport_type === "snooker").length})</button>
                </div>
              </section>

              <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-sm font-semibold text-slate-700">Competition
                    <select value={competitionFilter} onChange={(event) => setCompetitionFilter(event.target.value)} className="mt-1 block w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-slate-900">
                      <option value="all">All competitions</option>
                      {listedCompetitions.map((competition) => <option key={competition.id} value={competition.id}>{competition.name}</option>)}
                    </select>
                  </label>
                  <label className="text-sm font-semibold text-slate-700">Show
                    <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as typeof statusFilter)} className="mt-1 block w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-slate-900">
                      <option value="all">Previous weeks and this week</option>
                      <option value="previous">Previous weeks</option>
                      <option value="current">This week</option>
                      <option value="next">Next week</option>
                      <option value="decision_due">Decision due now</option>
                      <option value="overdue_unarranged">Overdue · no reschedule agreed</option>
                      <option value="awaiting_reschedule">Reschedule awaiting approval</option>
                      <option value="rescheduled">Approved reschedules</option>
                      <option value="rescheduled_overdue">Rescheduled · new deadline missed</option>
                    </select>
                  </label>
                </div>
              </section>

              {loading ? <section className="rounded-2xl border border-slate-200 bg-white p-5 text-slate-600 shadow-sm">Loading outstanding fixtures…</section> : null}
              {error ? <section className="rounded-2xl border border-rose-200 bg-rose-50 p-5 text-rose-900">{error}</section> : null}
              {!loading && !error ? (
                <section className="space-y-3">
                  {visibleFixtures.map((fixture) => {
                    const decisionDue = fixture.decisionDue;
                    const pendingReschedule = fixture.reschedule?.status === "pending";
                    const lastChance = isLegionMastersLeague(fixture.competition.name) && isSundayLastChance(new Date(), fixture.deadline);
                    const approvedReschedule = fixture.reschedule?.status === "approved";
                    const workflowLabel = fixture.pendingWalkover ? "Walkover awaiting review" : decisionDue
                      ? "Deadline passed · ready to void"
                      : pendingReschedule
                      ? "Reschedule requested · awaiting approval"
                      : approvedReschedule && fixture.overdue
                        ? "Rescheduled · new deadline missed"
                        : approvedReschedule
                          ? "Rescheduled · within new window"
                          : fixture.overdue
                            ? "Overdue · no reschedule agreed"
                            : fixture.graceApplied
                              ? "Exceptional grace period · ends 22 November"
                              : fixture.weekBucket === "next"
                                ? "Scheduled next week"
                                : fixture.weekBucket === "current"
                                  ? "Scheduled this week"
                                  : "Within extended playing window";
                    const contacts = contactsByMatch[fixture.match.id];
                    return (
                    <article key={fixture.match.id} className={`rounded-2xl border bg-white p-4 shadow-sm ${fixture.overdue && !pendingReschedule ? "border-rose-200" : pendingReschedule ? "border-violet-200" : "border-amber-200"}`}>
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap gap-2">
                            <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${decisionDue ? "bg-red-600 text-white" : pendingReschedule ? "bg-violet-100 text-violet-900" : fixture.overdue ? "bg-rose-100 text-rose-800" : "bg-amber-100 text-amber-900"}`}>{workflowLabel}</span>
                            {fixture.match.status === "in_progress" ? <span className="rounded-full bg-sky-100 px-2.5 py-1 text-xs font-bold text-sky-800">In progress</span> : null}
                          </div>
                          <p className="mt-2 text-xs font-bold uppercase tracking-[0.14em] text-teal-700">{fixture.competition.name}</p>
                          <h2 className="mt-1 text-xl font-black text-slate-950">{fixture.playerOne} vs {fixture.playerTwo}</h2>
                          {fixture.pendingWalkover && admin.isSuper ? <Link href="/walkover-requests" className="text-sm font-bold text-amber-900 underline">Open walkover queue</Link> : null}
                          <p className="mt-1 text-sm text-slate-600">Week {fixture.match.round_no ?? "—"} · Match {fixture.match.match_no ?? "—"} · Playing week beginning {displayDate(fixture.playingWeek)}</p>
                          {fixture.playCutoff < fixture.deadline ? <p className="mt-2 text-sm font-semibold text-slate-700">Finish playing by: {displayDeadline(fixture.playCutoff)}</p> : null}
                          <p className={`mt-1 text-sm font-semibold ${fixture.overdue ? "text-rose-800" : "text-slate-700"}`}>Submit a result or reschedule request by: {displayDeadline(fixture.deadline)}</p>
                          <p className="mt-1 text-sm font-semibold text-slate-700">Eligible for organiser review after {displayDeadline(fixture.awardAt)}. An unresolved fixture can be voided with no points; players can still submit results until you close it.</p>
                          {fixture.deadlineException ? <p className="mt-2 rounded-xl border border-indigo-300 bg-indigo-50 px-3 py-2 text-sm font-semibold text-indigo-950"><strong>Exceptional deadline granted:</strong> {fixture.deadlineException.reason} This fixture remains open until {displayDeadline(fixture.deadline)}.</p> : null}
                          {fixture.graceApplied ? <p className="mt-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-bold text-amber-950">One-off grace period: this fixture remains playable until Sunday 22 November at 10:30pm. Normal enforcement begins Monday 23 November.</p> : null}
                          {fixture.reschedule ? <p className={`mt-2 rounded-xl border px-3 py-2 text-sm ${pendingReschedule ? "border-violet-200 bg-violet-50 text-violet-950" : "border-amber-200 bg-amber-50 text-amber-950"}`}>{pendingReschedule ? "Requested move" : "Moved"} from the week beginning <strong>{displayDate(fixture.reschedule.original_scheduled_for)}</strong> to <strong>{displayDate(fixture.reschedule.requested_scheduled_for)}</strong>{pendingReschedule ? "; this still needs approval." : "."}</p> : null}
                          {(() => {
                            const history = rescheduleHistoryByMatch.get(fixture.match.id) ?? [];
                            return (
                              <details className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
                                <summary className="cursor-pointer font-bold text-slate-900">
                                  Reschedule history ({history.length})
                                </summary>
                                {history.length ? (
                                  <div className="mt-3 space-y-2">
                                    {history.map((request) => {
                                      const requester = request.requester_player_id
                                        ? playerNameById.get(request.requester_player_id) ?? "Unknown player"
                                        : "Super User / system";
                                      return (
                                        <div key={request.id} className="rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-700">
                                          <div className="flex flex-wrap items-center justify-between gap-2">
                                            <strong className="text-slate-950">Requested by {requester}</strong>
                                            <span className={`rounded-full px-2 py-1 text-xs font-bold uppercase ${request.status === "approved" ? "bg-emerald-100 text-emerald-800" : request.status === "rejected" ? "bg-rose-100 text-rose-800" : "bg-violet-100 text-violet-800"}`}>{request.status}</span>
                                          </div>
                                          <p className="mt-1">Move from <strong>{displayDate(request.original_scheduled_for)}</strong> to <strong>{displayDate(request.requested_scheduled_for)}</strong>.</p>
                                          {request.note ? <p className="mt-1"><strong>Reason:</strong> {request.note}</p> : null}
                                          <p className="mt-1 text-xs text-slate-500">Requested {new Date(request.created_at).toLocaleString("en-GB")}{request.reviewed_at ? ` · Reviewed ${new Date(request.reviewed_at).toLocaleString("en-GB")}` : ""}</p>
                                        </div>
                                      );
                                    })}
                                  </div>
                                ) : <p className="mt-2 text-sm text-slate-600">No reschedule request has ever been recorded for this fixture.</p>}
                              </details>
                            );
                          })()}
                          <div className="mt-4 flex flex-wrap gap-2">
                            {decisionDue ? <button type="button" disabled={decisionBusyId === fixture.match.id} onClick={() => void voidExpiredFixture(fixture)} className="rounded-xl bg-red-700 px-4 py-2 text-sm font-bold text-white transition hover:bg-red-800 disabled:opacity-50">{decisionBusyId === fixture.match.id ? "Voiding & emailing…" : "Void fixture — no points"}</button> : null}
                            {admin.isSuper ? <>
                              <button type="button" onClick={() => { setExceptionFixture(fixture); window.scrollTo({ top: 0, behavior: "smooth" }); }} className="rounded-xl border border-indigo-400 bg-indigo-50 px-4 py-2 text-sm font-bold text-indigo-900">{fixture.deadlineException ? "Extend exception" : "Grant exception"}</button>
                              {fixture.deadlineException ? <button type="button" disabled={exceptionBusy} onClick={() => void removeDeadlineException(fixture)} className="rounded-xl border border-indigo-300 bg-white px-4 py-2 text-sm font-bold text-indigo-900 disabled:opacity-50">Remove exception</button> : null}
                            </> : null}
                            <Link href={`/matches/${fixture.match.id}`} className="rounded-xl bg-teal-700 px-4 py-2 text-sm font-bold text-white transition hover:bg-teal-800">{fixture.overdue ? "Review, reschedule or decide" : "Open fixture"}</Link>
                            {pendingReschedule && admin.isSuper ? <><button type="button" disabled={rescheduleBusyId === fixture.reschedule?.id} onClick={() => void reviewReschedule(fixture, "approved")} className="rounded-xl border border-violet-700 bg-violet-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">Approve new week</button><button type="button" disabled={rescheduleBusyId === fixture.reschedule?.id} onClick={() => void reviewReschedule(fixture, "rejected")} className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-2 text-sm font-bold text-rose-900 disabled:opacity-50">Reject request</button></> : null}
                            <button type="button" disabled={reminderBusyId === fixture.match.id || (lastChance && pendingReschedule)} onClick={() => void sendEmailReminders(fixture.match.id, lastChance)} className="rounded-xl border border-sky-300 bg-sky-50 px-4 py-2 text-sm font-bold text-sky-900 disabled:opacity-50">{reminderBusyId === fixture.match.id ? "Sending…" : lastChance ? "Email last-chance reminder" : "Email both players"}</button>
                            <button type="button" disabled={contactLoadingId === fixture.match.id} onClick={() => void loadContacts(fixture.match.id)} className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2 text-sm font-bold text-emerald-900 disabled:opacity-50">{contactLoadingId === fixture.match.id ? "Loading…" : contacts ? "Hide WhatsApp options" : "WhatsApp players"}</button>
                          </div>
                          {contacts ? <div className="mt-3 grid gap-2 sm:grid-cols-2">{contacts.map((contact) => {
                            const number = contact.phone ? whatsappNumber(contact.phone) : "";
                            const opponent = contact.playerId === fixture.match.player1_id ? fixture.playerTwo : fixture.playerOne;
                            const playText = fixture.playCutoff < fixture.deadline ? ` Finish playing by ${displayDeadline(fixture.playCutoff)}.` : "";
                            const reminderText = `Hi ${contact.name.split(/\s+/)[0]}, just a reminder about your ${fixture.competition.name} fixture against ${opponent}. ${workflowLabel}.${playText} Submit a result or reschedule request by ${displayDeadline(fixture.deadline)}. If it remains unresolved after ${displayDeadline(fixture.awardAt)}, it can be voided with no points to either player. ${appOrigin}/my-fixtures`;
                            return <div key={contact.playerId} className="rounded-xl border border-slate-200 bg-slate-50 p-3"><p className="font-bold text-slate-900">{contact.name}</p>{number ? <a href={`https://wa.me/${number}?text=${encodeURIComponent(reminderText)}`} target="_blank" rel="noreferrer" className="mt-2 inline-flex rounded-lg bg-[#25D366] px-3 py-2 text-sm font-bold text-white">Open WhatsApp</a> : <p className="mt-2 text-xs text-slate-500">No mobile number recorded.</p>}</div>;
                          })}</div> : null}
                        </div>
                      </div>
                    </article>
                  );})}
                  {!visibleFixtures.length ? <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-5 text-emerald-950">No fixtures match this filter.</div> : null}
                </section>
              ) : null}
            </>
          ) : null}
        </RequireAuth>
      </div>
    </main>
  );
}
