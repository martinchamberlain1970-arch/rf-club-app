"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import RequireAuth from "@/components/RequireAuth";
import ScreenHeader from "@/components/ScreenHeader";
import usePremiumStatus from "@/components/usePremiumStatus";
import useAdminStatus from "@/components/useAdminStatus";
import { supabase } from "@/lib/supabase";
import { logAudit } from "@/lib/audit";
import { calculateSnookerHandicapStarts, MAX_SNOOKER_START } from "@/lib/snooker-handicap";
import {
  getLeagueFixtureDeadline,
  getLeagueFixtureEffectiveFinalDeadline,
  getLeagueFixturePlayingCutoff,
} from "@/lib/league-deadline";
import ConfirmModal from "@/components/ConfirmModal";
import InfoModal from "@/components/InfoModal";
import MessageModal from "@/components/MessageModal";
import { assignFixtureBookings, fixtureBookingLabel, type FixtureBooking } from "@/lib/fixture-bookings";
import { formatMatchHandicapStart } from "@/lib/match-handicap";
import { fixtureResultEntryState } from "@/lib/fixture-result-entry";
import { isLegionMastersLeague } from "@/lib/legion-masters";
import PlayingExceptionForm from "@/components/PlayingExceptionForm";
import WalkoverRequestForm from "@/components/WalkoverRequestForm";
import { walkoverReturnPath } from "@/lib/walkover-return";

type Match = {
  id: string;
  competition_id: string;
  round_no: number | null;
  match_no: number | null;
  best_of: number;
  status: "pending" | "in_progress" | "complete" | "bye";
  match_mode: "singles" | "doubles";
  is_archived?: boolean | null;
  player1_id: string | null;
  player2_id: string | null;
  team1_player1_id: string | null;
  team1_player2_id: string | null;
  team2_player1_id: string | null;
  team2_player2_id: string | null;
  winner_player_id: string | null;
  opening_break_player_id?: string | null;
  rating_applied_at?: string | null;
  scheduled_for?: string | null;
  team1_handicap_start?: number | null;
  team2_handicap_start?: number | null;
};

type Player = {
  id: string;
  display_name: string;
  full_name: string | null;
  avatar_url?: string | null;
  rating_pool?: number | null;
  rating_snooker?: number | null;
  peak_rating_pool?: number | null;
  peak_rating_snooker?: number | null;
  rated_matches_pool?: number | null;
  rated_matches_snooker?: number | null;
  snooker_handicap?: number | null;
};
type KnockoutRoundBestOf = {
  round1?: number;
  semi_final?: number;
  final?: number;
};

type CompetitionSettings = {
  id: string;
  name: string;
  sport_type: "snooker" | "pool_8_ball" | "pool_9_ball";
  location_id?: string | null;
  competition_format: "knockout" | "league";
  is_practice?: boolean;
  app_assign_opening_break: boolean;
  knockout_round_best_of: KnockoutRoundBestOf | null;
  handicap_enabled?: boolean;
  league_schedule_mode?: "weekly" | "one_day";
};

type FixtureContact = {
  playerId: string;
  name: string;
  email: string | null;
  phone: string | null;
};

const whatsappContactHref = (phone: string, message: string) => {
  let digits = phone.replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith("0")) digits = `44${digits.slice(1)}`;
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
};

type FrameRow = {
  frame_number: number;
  winner_player_id: string | null;
  break_and_run: boolean;
  run_out_against_break: boolean;
  is_walkover_award: boolean;
  masters_walkover_award?: boolean;
  team1_points: number | null;
  team2_points: number | null;
  breaks_over_30_team1_values: number[] | null;
  breaks_over_30_team2_values: number[] | null;
  high_break_team1: number | null;
  high_break_team2: number | null;
};

type FrameInput = {
  frame_number: number;
  winner_side: 0 | 1 | 2;
  break_and_run: boolean;
  run_out_against_break: boolean;
  team1_points: number;
  team2_points: number;
  breaks_over_30_team1_values_text: string;
  breaks_over_30_team2_values_text: string;
};

type ResultSubmission = {
  id: string;
  match_id: string;
  submitted_by_user_id: string | null;
  competition_entry_id: string | null;
  submitted_at: string;
  team1_score: number;
  team2_score: number;
  break_and_run: boolean;
  run_out_against_break: boolean;
  break_and_run_team1: number | null;
  break_and_run_team2: number | null;
  run_out_against_break_team1: number | null;
  run_out_against_break_team2: number | null;
  status: "pending" | "approved" | "rejected";
  reviewed_by_user_id: string | null;
  reviewed_at: string | null;
  note: string | null;
};

type LeagueRescheduleRequest = {
  id: string;
  match_id: string;
  requester_user_id: string;
  requester_player_id: string | null;
  original_scheduled_for: string;
  requested_scheduled_for: string;
  status: "pending" | "approved" | "rejected";
  reviewed_by_user_id: string | null;
  reviewed_at: string | null;
  note: string | null;
  created_at: string;
};

type CompetitionGameWeek = {
  roundNo: number;
  scheduledFor: string;
};

type FixtureDeadlineCase = {
  id: string;
  status: "pending_evidence" | "awarded_second" | "awarded_first" | "dismissed";
  final_deadline: string;
  review_until: string;
  evidence_note: string | null;
  evidence_submitted_at: string | null;
};

type FixtureDeadlinePolicy = {
  firstNamedPlayerId: string | null;
  finalDeadline: string | null;
  claimWindowOpens: string | null;
  reviewUntil: string | null;
  reschedule: { originalWeek: string | null; approvedWeek: string | null; pendingWeek: string | null; availableWeeks: string[] } | null;
};

type PlayingWindowException = {
  id: string;
  player_id: string;
  active_from: string;
  expires_on: string;
  note: string;
};

type FixtureDeadlineException = { extended_until: string; reason: string };

const RESCHEDULE_REASONS = [
  "Holiday",
  "Illness or injury",
  "Working away from home",
  "Exceptional work commitment",
  "Family or caring emergency",
  "Other exceptional reason",
] as const;

const rescheduleWeekLabel = (week: string) => new Date(`${week}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "Europe/London" });
const fixtureCutoffLabel = (value: Date) => value.toLocaleString("en-GB", { timeZone: "Europe/London", weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true });

const REJECTION_REASONS = [
  "Incorrect final score",
  "Wrong match or players selected",
  "Duplicate submission",
  "Other",
] as const;

function firstToWin(bestOf: number): number {
  return Math.floor(bestOf / 2) + 1;
}

function normalizeCount(value: number | null | undefined): number {
  return Math.max(0, value ?? 0);
}

function createEmptyFrame(frameNumber: number): FrameInput {
  return {
    frame_number: frameNumber,
    winner_side: 0,
    break_and_run: false,
    run_out_against_break: false,
    team1_points: 0,
    team2_points: 0,
    breaks_over_30_team1_values_text: "",
    breaks_over_30_team2_values_text: "",
  };
}

function parseBreakValues(raw: string): { ok: true; values: number[] } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, values: [] };
  const tokens = trimmed.split(/[,\s]+/).filter(Boolean);
  const values: number[] = [];
  for (const token of tokens) {
    const n = Number.parseInt(token, 10);
    if (!Number.isFinite(n)) return { ok: false, error: `Invalid break value "${token}". Use whole numbers only.` };
    if (n <= 30) return { ok: false, error: `Break value "${n}" must be over 30.` };
    values.push(n);
  }
  return { ok: true, values };
}

function validateBreaksAgainstPoints(
  teamLabel: string,
  points: number,
  values: number[]
): { ok: true } | { ok: false; error: string } {
  const total = values.reduce((acc, n) => acc + n, 0);
  const max = values.length ? Math.max(...values) : 0;
  if (total > points) {
    return {
      ok: false,
      error: `${teamLabel} has ${points} points in this frame, so break values totaling ${total} are not possible.`,
    };
  }
  if (max > points) {
    return {
      ok: false,
      error: `${teamLabel} has ${points} points in this frame, so break value ${max} is not possible.`,
    };
  }
  return { ok: true };
}

type RatingKeys = {
  rating: "rating_pool" | "rating_snooker";
  peak: "peak_rating_pool" | "peak_rating_snooker";
  matches: "rated_matches_pool" | "rated_matches_snooker";
};

function ratingKeysForSport(sport: "snooker" | "pool_8_ball" | "pool_9_ball"): RatingKeys {
  return sport === "snooker"
    ? { rating: "rating_snooker", peak: "peak_rating_snooker", matches: "rated_matches_snooker" }
    : { rating: "rating_pool", peak: "peak_rating_pool", matches: "rated_matches_pool" };
}

function expectedScore(teamA: number, teamB: number) {
  return 1 / (1 + Math.pow(10, (teamB - teamA) / 400));
}

function stableIndexFromSeed(seed: string, size: number): number {
  if (size <= 1) return 0;
  let hash = 0;
  for (const char of seed) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  }
  return hash % size;
}

function getLeagueFixtureWindow(scheduledFor: string | null | undefined, scheduleMode: "weekly" | "one_day" = "weekly", competitionName?: string | null) {
  if (!scheduledFor) return null;
  const [year, month, day] = scheduledFor.split("-").map((value) => Number.parseInt(value, 10));
  if (!year || !month || !day) return null;
  const opensAt = new Date(year, month - 1, day, scheduleMode === "one_day" ? 0 : 13, 0, 0, 0);
  const dueAt = scheduleMode === "one_day"
    ? new Date(year, month - 1, day, 23, 59, 59, 999)
    : getLeagueFixtureDeadline(scheduledFor, competitionName);
  if (!dueAt) return null;
  return { opensAt, dueAt };
}

async function withOperationTimeout<T>(operation: PromiseLike<T>, label: string, timeoutMs = 20_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      Promise.resolve(operation),
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} is taking longer than expected. Check your connection, refresh the fixture, and confirm whether it saved before trying again.`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function getMatchStatusLabel(match: Match | null) {
  if (!match) return "";
  if (match.status === "bye") return "Locked";
  if (match.status === "complete" && !match.winner_player_id) return "Void";
  return match.status.replace("_", " ");
}

function normalizeAvatarUrl(value: string | null | undefined) {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://") || trimmed.startsWith("/")) return trimmed;
  return null;
}

function kFactor(avgRating: number, avgMatches: number) {
  if (avgMatches < 30) return 32;
  if (avgRating >= 1800) return 16;
  return 20;
}

function getNextRoundBestOf(
  totalRounds: number,
  roundNo: number,
  fallbackBestOf: number,
  custom: KnockoutRoundBestOf | null | undefined
): number {
  if (!custom) return fallbackBestOf;
  if (roundNo >= totalRounds) return custom.final ?? fallbackBestOf;
  if (roundNo === totalRounds - 1) return custom.semi_final ?? fallbackBestOf;
  return custom.round1 ?? fallbackBestOf;
}

function resolveWinningSideForMatch(m: Match): 1 | 2 | 0 {
  if (!m.winner_player_id) return 0;
  if (m.match_mode === "singles") {
    if (m.winner_player_id === m.player1_id) return 1;
    if (m.winner_player_id === m.player2_id) return 2;
    return 0;
  }
  const t1 = [m.team1_player1_id, m.team1_player2_id];
  const t2 = [m.team2_player1_id, m.team2_player2_id];
  if (t1.includes(m.winner_player_id)) return 1;
  if (t2.includes(m.winner_player_id)) return 2;
  return 0;
}

function getTeamInfo(match: Match, names: Map<string, string>) {
  const isByeSingles = match.match_mode === "singles" && match.status === "bye" && match.player1_id && match.player1_id === match.player2_id;
  if (isByeSingles) {
    const a = names.get(match.player1_id ?? "") ?? "TBC";
    return {
      team1Label: a,
      team2Label: "BYE",
      team1Rep: match.player1_id,
      team2Rep: null,
    };
  }
  if (match.match_mode === "doubles") {
    const a = names.get(match.team1_player1_id ?? "") ?? "TBC";
    const b = names.get(match.team1_player2_id ?? "") ?? "TBC";
    const c = names.get(match.team2_player1_id ?? "") ?? "TBC";
    const d = names.get(match.team2_player2_id ?? "") ?? "TBC";
    return {
      team1Label: `${a} & ${b}`,
      team2Label: `${c} & ${d}`,
      team1Rep: match.team1_player1_id,
      team2Rep: match.team2_player1_id,
    };
  }
  return {
    team1Label: names.get(match.player1_id ?? "") ?? "TBC",
    team2Label: names.get(match.player2_id ?? "") ?? "TBC",
    team1Rep: match.player1_id,
    team2Rep: match.player2_id,
  };
}

type ExpectedResultPreview = {
  favoriteName: string;
  underdogName: string;
  favoriteExpectedPct: number;
  underdogExpectedPct: number;
  favoriteCurrentRating: number;
  underdogCurrentRating: number;
  favoriteCurrentHandicap: number | null;
  underdogCurrentHandicap: number | null;
  favoriteWinDelta: number;
  favoriteLossDelta: number;
  underdogWinDelta: number;
  underdogLossDelta: number;
};

export default function MatchPage() {
  const params = useParams();
  const router = useRouter();
  const premium = usePremiumStatus();
  const admin = useAdminStatus();
  const matchId = String(params.id ?? "");

  const [match, setMatch] = useState<Match | null>(null);
  const [players, setPlayers] = useState<Player[]>([]);
  const [competition, setCompetition] = useState<CompetitionSettings | null>(null);
  const [frames, setFrames] = useState<FrameInput[]>([]);
  const [mastersWalkoverRecorded, setMastersWalkoverRecorded] = useState(false);
  const [walkoverEmailStatus, setWalkoverEmailStatus] = useState<string | null>(null);
  const [loading, setLoading] = useState(() => Boolean(supabase));
  const [saving, setSaving] = useState(false);
  const [savingStage, setSavingStage] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(() => (supabase ? null : "Supabase is not configured."));
  const [confirmEditComplete, setConfirmEditComplete] = useState(false);
  const [submissions, setSubmissions] = useState<ResultSubmission[]>([]);
  const [rescheduleRequests, setRescheduleRequests] = useState<LeagueRescheduleRequest[]>([]);
  const [rescheduleReason, setRescheduleReason] = useState("");
  const [rescheduleDetails, setRescheduleDetails] = useState("");
  const [competitionGameWeeks, setCompetitionGameWeeks] = useState<CompetitionGameWeek[]>([]);
  const [adminRescheduleDate, setAdminRescheduleDate] = useState("");
  const [adminRescheduling, setAdminRescheduling] = useState(false);
  const [adminRescheduleError, setAdminRescheduleError] = useState<string | null>(null);
  const [playingExceptionOpen, setPlayingExceptionOpen] = useState(false);
  const [adminLocationId, setAdminLocationId] = useState<string | null>(null);
  const [viewerLinkedPlayerId, setViewerLinkedPlayerId] = useState<string | null>(null);
  const [assigningBreaker, setAssigningBreaker] = useState(false);
  const [confirmModal, setConfirmModal] = useState<{
    title: string;
    description: string;
    confirmLabel?: string;
    tone?: "default" | "danger";
    onConfirm: () => Promise<void> | void;
  } | null>(null);
  const [infoModal, setInfoModal] = useState<{ title: string; description: string } | null>(null);
  const [redirectAfterInfo, setRedirectAfterInfo] = useState(false);
  const [returnToFixturesAfterInfo, setReturnToFixturesAfterInfo] = useState(false);
  const [rescheduleJourney, setRescheduleJourney] = useState(false);
  const [reviewNowMs] = useState(() => Date.now());
  const [requestingReschedule, setRequestingReschedule] = useState(false);
  const livePoolSaveTimerRef = useRef<number | null>(null);
  const latestLivePoolFramesRef = useRef<FrameInput[]>([]);
  const frameSaveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const completionInFlightRef = useRef(false);
  const [rejectModal, setRejectModal] = useState<{
    submission: ResultSubmission;
    reason: string;
    comment: string;
  } | null>(null);
  const [expectedPreviewDismissed, setExpectedPreviewDismissed] = useState(false);
  const [fixtureContacts, setFixtureContacts] = useState<FixtureContact[]>([]);
  const [fixtureBooking, setFixtureBooking] = useState<FixtureBooking | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [deadlineCase, setDeadlineCase] = useState<FixtureDeadlineCase | null>(null);
  const [deadlinePolicy, setDeadlinePolicy] = useState<FixtureDeadlinePolicy | null>(null);
  const [playingWindowException, setPlayingWindowException] = useState<PlayingWindowException | null>(null);
  const [fixtureDeadlineException, setFixtureDeadlineException] = useState<FixtureDeadlineException | null>(null);

  const openDisplay = () => {
    if (!matchId) return;
    const url = `/display/quick/${matchId}`;
    window.open(url, "_blank", "noopener,noreferrer,width=1280,height=720");
  };

  const cardClass = "rounded-2xl border border-slate-200 bg-white p-5 shadow-sm";
  const subtleCardClass = "rounded-xl border border-slate-200 bg-slate-50 p-3";
  const buttonBaseClass = "rounded-xl border px-3 py-2 text-sm font-medium transition disabled:opacity-60";
  const buttonSecondaryClass = `${buttonBaseClass} border-slate-300 bg-white text-slate-700 hover:bg-slate-50`;
  const buttonSuccessClass = `${buttonBaseClass} border-emerald-700 bg-emerald-700 text-white`;
  const buttonDangerClass = `${buttonBaseClass} border-rose-300 bg-rose-50 text-rose-900`;

  useEffect(() => {
    const client = supabase;
    if (!client) return;

    let active = true;
    let loadTimeout: ReturnType<typeof setTimeout> | null = null;
    const finishLoading = () => {
      if (loadTimeout) {
        clearTimeout(loadTimeout);
        loadTimeout = null;
      }
      if (active) setLoading(false);
    };
    const load = async () => {
      setLoading(true);
      setLoadError(null);
      loadTimeout = setTimeout(() => {
        if (!active) return;
        setLoading(false);
        setLoadError("This match is taking longer than expected to load. Check your connection and try again.");
      }, 15_000);

      const mRes = await client
        .from("matches")
        .select("id,competition_id,round_no,match_no,best_of,status,match_mode,is_archived,player1_id,player2_id,team1_player1_id,team1_player2_id,team2_player1_id,team2_player2_id,winner_player_id,opening_break_player_id,rating_applied_at,scheduled_for,team1_handicap_start,team2_handicap_start")
        .eq("id", matchId)
        .maybeSingle();

      if (!active) return;
      if (mRes.error || !mRes.data) {
        finishLoading();
        setLoadError(mRes.error?.message ?? "Match not found.");
        return;
      }
      const loadedMatch = mRes.data as Match;
      setMatch(loadedMatch);
      setConfirmEditComplete(loadedMatch.status !== "complete");

      const authRes = await withOperationTimeout(client.auth.getUser(), "Checking your account", 12_000);
      const signedInUserId = authRes.data.user?.id ?? null;
      let linkedPlayerId: string | null = null;
      if (signedInUserId) {
        const linkRes = await client.from("app_users").select("linked_player_id").eq("id", signedInUserId).maybeSingle();
        linkedPlayerId = (linkRes.data?.linked_player_id as string | null) ?? null;
      }

      const matchPlayerIds = [...new Set([
        loadedMatch.player1_id,
        loadedMatch.player2_id,
        loadedMatch.team1_player1_id,
        loadedMatch.team1_player2_id,
        loadedMatch.team2_player1_id,
        loadedMatch.team2_player2_id,
      ].filter(Boolean) as string[])];
      const [adminLocRes, playersRes, competitionRes, framesRes, submissionsRes, bookingsRes, playingExceptionsRes, deadlineExceptionRes] = await Promise.all([
        (async () => {
          if (!signedInUserId || admin.isSuper || !admin.isAdmin) return null;
          const linked = linkedPlayerId;
          if (!linked) return null;
          const p = await client.from("players").select("location_id").eq("id", linked).maybeSingle();
          return (p.data?.location_id as string | null) ?? null;
        })(),
        client
          .from("players")
          .select("id,display_name,full_name,avatar_url,rating_pool,rating_snooker,peak_rating_pool,peak_rating_snooker,rated_matches_pool,rated_matches_snooker,snooker_handicap"),
        client
          .from("competitions")
          .select("id,name,sport_type,location_id,competition_format,is_practice,app_assign_opening_break,knockout_round_best_of,handicap_enabled,league_schedule_mode")
          .eq("id", loadedMatch.competition_id)
          .maybeSingle(),
        client
          .from("frames")
          .select(
            "frame_number,winner_player_id,break_and_run,run_out_against_break,is_walkover_award,masters_walkover_award,team1_points,team2_points,breaks_over_30_team1_values,breaks_over_30_team2_values,high_break_team1,high_break_team2"
          )
          .eq("match_id", matchId)
          .order("frame_number", { ascending: true }),
        client
          .from("result_submissions")
          .select("id,match_id,submitted_by_user_id,competition_entry_id,submitted_at,team1_score,team2_score,break_and_run,run_out_against_break,break_and_run_team1,break_and_run_team2,run_out_against_break_team1,run_out_against_break_team2,status,reviewed_by_user_id,reviewed_at,note")
          .eq("match_id", matchId)
          .order("submitted_at", { ascending: false }),
        loadedMatch.player1_id && loadedMatch.player2_id && loadedMatch.player1_id !== loadedMatch.player2_id
          ? client
              .from("table_reservations")
              .select("id,competition_id,participant_one_player_id,participant_two_player_id,starts_at,ends_at,purpose,status")
              .eq("competition_id", loadedMatch.competition_id)
              .eq("purpose", "fixture")
              .eq("status", "booked")
              .or(`participant_one_player_id.eq.${loadedMatch.player1_id},participant_two_player_id.eq.${loadedMatch.player1_id}`)
          : Promise.resolve({ data: [], error: null }),
        matchPlayerIds.length
          ? client
              .from("league_playing_window_exceptions")
              .select("id,player_id,active_from,expires_on,note")
              .eq("competition_id", loadedMatch.competition_id)
              .in("player_id", matchPlayerIds)
          : Promise.resolve({ data: [], error: null }),
        client
          .from("league_fixture_deadline_exceptions")
          .select("extended_until,reason")
          .eq("match_id", matchId)
          .eq("is_active", true)
          .maybeSingle(),
      ]);

      if (!active) return;
      if (playersRes.error || competitionRes.error || framesRes.error || submissionsRes.error || playingExceptionsRes.error || deadlineExceptionRes.error || !playersRes.data || !competitionRes.data || !framesRes.data) {
        finishLoading();
        setLoadError(
          [
            playersRes.error?.message && `Players: ${playersRes.error.message}`,
            competitionRes.error?.message && `Competition: ${competitionRes.error.message}`,
            framesRes.error?.message && `Frames: ${framesRes.error.message}`,
            submissionsRes.error?.message && `Submissions: ${submissionsRes.error.message}`,
            playingExceptionsRes.error?.message && `Early-play exception: ${playingExceptionsRes.error.message}`,
            deadlineExceptionRes.error?.message && `Deadline exception: ${deadlineExceptionRes.error.message}`,
            !playersRes.data && "Players: missing data",
            !competitionRes.data && "Competition: missing data",
            !framesRes.data && "Frames: missing data",
          ]
            .filter(Boolean)
            .join(" · ") || "Failed to load match dependencies."
        );
        return;
      }

      const effectiveMatch = loadedMatch;
      const effectiveFrameRows = ((framesRes.data ?? []) as unknown) as FrameRow[];
      setMastersWalkoverRecorded(effectiveFrameRows.some((row) => row.masters_walkover_award));
      const effectiveSubmissionRows = ((submissionsRes.data ?? []) as unknown) as ResultSubmission[];
      let effectiveRescheduleRows: LeagueRescheduleRequest[] = [];
      const sessionRes = await withOperationTimeout(client.auth.getSession(), "Checking your session", 12_000);
      const accessToken = sessionRes.data.session?.access_token ?? null;
      if (accessToken) {
        const contactResponse = await fetch(`/api/matches/${matchId}/contacts`, {
          headers: { Authorization: `Bearer ${accessToken}` },
        }).catch(() => null);
        if (contactResponse?.ok) {
          const contactData = await contactResponse.json().catch(() => ({}));
          if (active) setFixtureContacts((contactData.contacts ?? []) as FixtureContact[]);
        } else if (active) {
          setFixtureContacts([]);
        }
        if (competitionRes.data.competition_format === "league" && competitionRes.data.league_schedule_mode !== "one_day") {
          const deadlineResponse = await fetch(`/api/fixture-deadline-cases?matchId=${encodeURIComponent(matchId)}`, {
            headers: { Authorization: `Bearer ${accessToken}` },
          }).catch(() => null);
          if (deadlineResponse?.ok) {
            const deadlineData = await deadlineResponse.json().catch(() => ({}));
            if (active) {
              setDeadlineCase((deadlineData.case ?? null) as FixtureDeadlineCase | null);
              setDeadlinePolicy({
                firstNamedPlayerId: deadlineData.firstNamedPlayerId ?? null,
                finalDeadline: deadlineData.finalDeadline ?? null,
                claimWindowOpens: deadlineData.claimWindowOpens ?? null,
                reviewUntil: deadlineData.reviewUntil ?? null,
                reschedule: deadlineData.reschedule ?? null,
              });
            }
          }
        }
      }
      if (competitionRes.data.competition_format === "league") {
        const matchRescheduleRes = await client
          .from("league_reschedule_requests")
          .select("id,match_id,requester_user_id,requester_player_id,original_scheduled_for,requested_scheduled_for,status,reviewed_by_user_id,reviewed_at,note,created_at")
          .eq("match_id", matchId)
          .order("created_at", { ascending: false });
        if (matchRescheduleRes.error) {
          finishLoading();
          setLoadError(matchRescheduleRes.error.message || "Failed to load reschedule requests.");
          return;
        }
        effectiveRescheduleRows = ((matchRescheduleRes.data ?? []) as unknown) as LeagueRescheduleRequest[];

        const gameWeeksResult = await client
          .from("matches")
          .select("round_no,scheduled_for")
          .eq("competition_id", loadedMatch.competition_id)
          .eq("is_archived", false)
          .not("scheduled_for", "is", null)
          .order("scheduled_for", { ascending: true });
        if (gameWeeksResult.error) {
          finishLoading();
          setLoadError(gameWeeksResult.error.message || "Failed to load competition game weeks.");
          return;
        }
        const uniqueWeeks = new Map<string, number>();
        for (const row of gameWeeksResult.data ?? []) {
          if (row.scheduled_for && !uniqueWeeks.has(row.scheduled_for)) uniqueWeeks.set(row.scheduled_for, row.round_no ?? 1);
        }
        setCompetitionGameWeeks([...uniqueWeeks.entries()].map(([scheduledFor, roundNo]) => ({ scheduledFor, roundNo })));
      } else {
        setCompetitionGameWeeks([]);
      }

      const loadedPlayers = (playersRes.data as unknown) as Player[];
      const names = new Map(loadedPlayers.map((p) => [p.id, p.full_name?.trim() ? p.full_name : p.display_name]));
      const teams = getTeamInfo(effectiveMatch, names);

      const existing = effectiveFrameRows
        .filter((x) => !x.is_walkover_award)
        .map((x) => ({
          frame_number: x.frame_number,
          winner_side:
            x.winner_player_id === teams.team1Rep
              ? (1 as const)
              : x.winner_player_id === teams.team2Rep
                ? (2 as const)
                : (x.team1_points ?? 0) > (x.team2_points ?? 0)
                  ? (1 as const)
                  : (x.team2_points ?? 0) > (x.team1_points ?? 0)
                    ? (2 as const)
                    : (0 as const),
          break_and_run: x.break_and_run,
          run_out_against_break: x.run_out_against_break,
          team1_points: normalizeCount(x.team1_points),
          team2_points: normalizeCount(x.team2_points),
          breaks_over_30_team1_values_text: (x.breaks_over_30_team1_values ?? []).join(", "),
          breaks_over_30_team2_values_text: (x.breaks_over_30_team2_values ?? []).join(", "),
        }));

      setMatch(effectiveMatch);
      setPlayers(loadedPlayers);
      setAdminLocationId(adminLocRes ?? null);
      setViewerLinkedPlayerId(linkedPlayerId);
      const loadedCompetition = (competitionRes.data as unknown) as CompetitionSettings;
      const isFixedRackLeague = loadedCompetition.competition_format === "league" && loadedCompetition.sport_type !== "snooker";
      setCompetition(loadedCompetition);
      const londonToday = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
      const activePlayingException = (((playingExceptionsRes.data ?? []) as unknown) as PlayingWindowException[])
        .find((exception) => exception.active_from <= londonToday && exception.expires_on >= londonToday) ?? null;
      setPlayingWindowException(activePlayingException);
      setFixtureDeadlineException((deadlineExceptionRes.data as FixtureDeadlineException | null) ?? null);
      const loadedBookings = bookingsRes.error ? [] : (((bookingsRes.data ?? []) as unknown) as FixtureBooking[]);
      setFixtureBooking(assignFixtureBookings([loadedMatch], loadedBookings).get(loadedMatch.id) ?? null);
      setFrames(
        isFixedRackLeague
          ? Array.from({ length: effectiveMatch.best_of }, (_, index) =>
              existing.find((frame) => frame.frame_number === index + 1) ?? createEmptyFrame(index + 1)
            )
          : existing.length > 0
            ? existing
            : [createEmptyFrame(1)]
      );
      setSubmissions(effectiveSubmissionRows);
      setRescheduleRequests(effectiveRescheduleRows);
      setLoadError(null);
      finishLoading();
    };

    void load().catch((error: unknown) => {
      if (!active) return;
      finishLoading();
      setLoadError(error instanceof Error ? error.message : "The match could not be loaded. Please try again.");
    });
    return () => {
      active = false;
      if (loadTimeout) clearTimeout(loadTimeout);
    };
  }, [matchId, admin.loading, admin.isAdmin, admin.isSuper, loadAttempt]);

  useEffect(() => () => {
    if (livePoolSaveTimerRef.current) window.clearTimeout(livePoolSaveTimerRef.current);
  }, []);

  const nameMap = useMemo(() => new Map(players.map((p) => [p.id, p.full_name?.trim() ? p.full_name : p.display_name])), [players]);
  const avatarMap = useMemo(() => new Map(players.map((p) => [p.id, normalizeAvatarUrl(p.avatar_url)])), [players]);
  const teams = useMemo(() => (match ? getTeamInfo(match, nameMap) : null), [match, nameMap]);
  const isSnooker = competition?.sport_type === "snooker";
  const isHandicappedSnookerMatch = Boolean(isSnooker && competition?.handicap_enabled && match?.match_mode === "singles");
  const openingBreakerName = match?.opening_break_player_id ? nameMap.get(match.opening_break_player_id) ?? null : null;
  const isByeMatch = useMemo(
    () => !!(match && match.match_mode === "singles" && match.status === "bye" && match.player1_id && match.player1_id === match.player2_id),
    [match]
  );
  const isArchived = Boolean(match?.is_archived);
  const isMastersLeagueFixture = competition?.competition_format === "league" && competition.league_schedule_mode !== "one_day" && isLegionMastersLeague(competition.name);
  const mastersAwardScore = competition?.sport_type === "snooker" ? "1–0" : "3–0";
  const isVoidedMatch = Boolean(match?.status === "complete" && !match?.winner_player_id);

  const wins = useMemo(() => {
    return {
      team1: frames.filter((f) => f.winner_side === 1).length,
      team2: frames.filter((f) => f.winner_side === 2).length,
    };
  }, [frames]);

  const isFixedRackLeague = Boolean(
    competition?.competition_format === "league" && competition.sport_type !== "snooker"
  );
  const completedRackCount = wins.team1 + wins.team2;

  const canSaveResult = useMemo(() => {
    if (!match) return false;
    if (isFixedRackLeague) return completedRackCount === match.best_of;
    const target = firstToWin(match.best_of);
    return wins.team1 >= target || wins.team2 >= target;
  }, [completedRackCount, isFixedRackLeague, match, wins.team1, wins.team2]);
  const matchWinnerLabel = useMemo(() => {
    if (!match || !teams) return null;
    if (isFixedRackLeague) {
      if (completedRackCount !== match.best_of) return null;
      return wins.team1 > wins.team2 ? teams.team1Label : teams.team2Label;
    }
    const target = firstToWin(match.best_of);
    if (wins.team1 >= target) return teams.team1Label;
    if (wins.team2 >= target) return teams.team2Label;
    return null;
  }, [completedRackCount, isFixedRackLeague, match, teams, wins.team1, wins.team2]);
  const userPendingSubmission = useMemo(() => {
    if (!admin.userId) return null;
    return submissions.find((s) => s.submitted_by_user_id === admin.userId && s.status === "pending") ?? null;
  }, [admin.userId, submissions]);
  const canAdminManageMatch = admin.isAdmin || admin.isSuper;
  const hasPendingSubmission = useMemo(() => submissions.some((s) => s.status === "pending"), [submissions]);
  const pendingSubmissionForReview = useMemo(() => submissions.find((s) => s.status === "pending") ?? null, [submissions]);
  const adminReviewOnly = Boolean(canAdminManageMatch && hasPendingSubmission && !isArchived && !isByeMatch);
  const userApprovedSubmission = useMemo(() => {
    if (!admin.userId) return null;
    return submissions.find((s) => s.submitted_by_user_id === admin.userId && s.status === "approved") ?? null;
  }, [admin.userId, submissions]);
  const userLatestRejectedSubmission = useMemo(() => {
    if (!admin.userId) return null;
    return (
      submissions
        .filter((s) => s.submitted_by_user_id === admin.userId && s.status === "rejected")
        .sort((a, b) => Date.parse(b.submitted_at) - Date.parse(a.submitted_at))[0] ?? null
    );
  }, [admin.userId, submissions]);
  const userSubmissionLocked = Boolean(userPendingSubmission || userApprovedSubmission || match?.status === "complete");
  const viewerCanEditThisMatch = useMemo(() => {
    if (!match || !viewerLinkedPlayerId) return false;
    if (match.match_mode === "singles") {
      return match.player1_id === viewerLinkedPlayerId || match.player2_id === viewerLinkedPlayerId;
    }
    return [
      match.team1_player1_id,
      match.team1_player2_id,
      match.team2_player1_id,
      match.team2_player2_id,
    ].includes(viewerLinkedPlayerId);
  }, [match, viewerLinkedPlayerId]);
  const deadlineScheduledFor = useMemo(() => {
    if (deadlinePolicy?.reschedule?.originalWeek) return deadlinePolicy.reschedule.originalWeek;
    const approved = rescheduleRequests
      .filter((request) => request.status === "approved")
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
    return approved[0]?.original_scheduled_for ?? match?.scheduled_for ?? null;
  }, [deadlinePolicy?.reschedule?.originalWeek, match?.scheduled_for, rescheduleRequests]);
  const leagueFixtureWindow = useMemo(() => {
    if (!match || competition?.competition_format !== "league") return null;
    const normalWindow = getLeagueFixtureWindow(deadlineScheduledFor, competition.league_schedule_mode ?? "weekly", competition.name);
    if (!normalWindow || competition.league_schedule_mode === "one_day") return normalWindow;
    return {
      opensAt: new Date(normalWindow.opensAt.getTime() - 7 * 24 * 60 * 60 * 1000),
      dueAt: getLeagueFixtureEffectiveFinalDeadline(deadlineScheduledFor, competition.name, fixtureDeadlineException?.extended_until) ?? normalWindow.dueAt,
    };
  }, [competition, deadlineScheduledFor, fixtureDeadlineException?.extended_until, match]);
  const finalSubmissionDeadline = leagueFixtureWindow?.dueAt ?? (deadlinePolicy?.finalDeadline ? new Date(deadlinePolicy.finalDeadline) : null);
  const finalPlayingCutoff = finalSubmissionDeadline ? getLeagueFixturePlayingCutoff(finalSubmissionDeadline, competition?.name) : null;
  const canGrantPlayingException = admin.isSuper && !isByeMatch && !isArchived && Boolean(match?.scheduled_for)
    && (match?.status === "pending" || match?.status === "in_progress")
    && competition?.competition_format === "league" && competition.league_schedule_mode !== "one_day";
  const resultEntryState = useMemo(() => fixtureResultEntryState({
    status: match?.status,
    archived: isArchived,
    oneDay: competition?.league_schedule_mode === "one_day",
    window: leagueFixtureWindow,
    earlyPlayException: Boolean(playingWindowException),
    now: new Date(),
  }), [match?.status, isArchived, competition?.league_schedule_mode, leagueFixtureWindow, playingWindowException]);
  const participantResultEntryOpen = resultEntryState === "open" || resultEntryState === "overdue";
  const pendingRescheduleWeek = deadlinePolicy?.reschedule?.pendingWeek ?? rescheduleRequests.find((request) => request.status === "pending")?.requested_scheduled_for;
  const approvedRescheduleWeek = deadlinePolicy?.reschedule?.approvedWeek ?? rescheduleRequests.find((request) => request.status === "approved")?.requested_scheduled_for;
  const rescheduleTargetDates = deadlinePolicy?.reschedule?.availableWeeks ?? [];
  const latestRescheduleForMatch = useMemo(() => rescheduleRequests[0] ?? null, [rescheduleRequests]);
  const isSavedMastersWalkover = Boolean(mastersWalkoverRecorded && match?.status === "complete" && match.winner_player_id);
  const canAdminEditFrames = Boolean(!isByeMatch && !isArchived && canAdminManageMatch && !adminReviewOnly && !isSavedMastersWalkover);
  const canParticipantEditFrames = Boolean(
    !admin.loading &&
      !canAdminManageMatch &&
      viewerCanEditThisMatch &&
      !userSubmissionLocked &&
      !isByeMatch &&
      !isArchived &&
      participantResultEntryOpen
  );
  const canEditFrames = canAdminEditFrames || canParticipantEditFrames;
  const canRequestReschedule = Boolean(
    competition?.competition_format === "league" &&
      competition?.league_schedule_mode !== "one_day" &&
      viewerCanEditThisMatch &&
      !isByeMatch &&
      !isArchived &&
      !isVoidedMatch &&
      match?.status !== "complete" &&
      match?.scheduled_for &&
      !userPendingSubmission &&
      !userApprovedSubmission &&
      !pendingRescheduleWeek &&
      rescheduleTargetDates.length > 0
  );
  useEffect(() => {
    if (loading || !match || !competition || !viewerCanEditThisMatch || window.location.hash !== "#reschedule-fixture") return;
    setRescheduleJourney(true);
    const timer = window.setTimeout(() => {
      document.getElementById("reschedule-fixture")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 100);
    return () => window.clearTimeout(timer);
  }, [competition, loading, match, viewerCanEditThisMatch]);
  const availableAdminGameWeeks = useMemo(() => {
    if (!competition || !match?.scheduled_for) return [];
    const now = new Date();
    return competitionGameWeeks.filter((week) => {
      if (week.scheduledFor === match.scheduled_for) return false;
      const deadline = getLeagueFixtureDeadline(week.scheduledFor, competition.name);
      return Boolean(deadline && deadline > now);
    });
  }, [competition, competitionGameWeeks, match?.scheduled_for]);
  const expectedPreview = useMemo<ExpectedResultPreview | null>(() => {
    if (!match || !competition || match.match_mode !== "singles" || competition.competition_format === "league") return null;
    if (match.status === "complete" || match.status === "bye") return null;
    if (!match.player1_id || !match.player2_id) return null;
    const playerA = players.find((entry) => entry.id === match.player1_id) ?? null;
    const playerB = players.find((entry) => entry.id === match.player2_id) ?? null;
    if (!playerA || !playerB) return null;
    const keys = ratingKeysForSport(competition.sport_type);
    const ratingA = Number(playerA[keys.rating] ?? 1000);
    const ratingB = Number(playerB[keys.rating] ?? 1000);
    const matchesA = Number(playerA[keys.matches] ?? 0);
    const matchesB = Number(playerB[keys.matches] ?? 0);
    const expectedA = expectedScore(ratingA, ratingB);
    const expectedB = 1 - expectedA;
    const factor = kFactor((ratingA + ratingB) / 2, (matchesA + matchesB) / 2);
    const deltaAWin = Math.round(factor * (1 - expectedA));
    const deltaALoss = Math.round(factor * (0 - expectedA));
    const deltaBWin = Math.round(factor * (1 - expectedB));
    const deltaBLoss = Math.round(factor * (0 - expectedB));
    const favoriteIsA = ratingA >= ratingB;
    const favorite = favoriteIsA ? playerA : playerB;
    const underdog = favoriteIsA ? playerB : playerA;
    return {
      favoriteName: favorite.full_name?.trim() || favorite.display_name,
      underdogName: underdog.full_name?.trim() || underdog.display_name,
      favoriteExpectedPct: Math.round((favoriteIsA ? expectedA : expectedB) * 100),
      underdogExpectedPct: Math.round((favoriteIsA ? expectedB : expectedA) * 100),
      favoriteCurrentRating: Math.round(favoriteIsA ? ratingA : ratingB),
      underdogCurrentRating: Math.round(favoriteIsA ? ratingB : ratingA),
      favoriteCurrentHandicap: competition.sport_type === "snooker" ? Number(favorite.snooker_handicap ?? 0) : null,
      underdogCurrentHandicap: competition.sport_type === "snooker" ? Number(underdog.snooker_handicap ?? 0) : null,
      favoriteWinDelta: favoriteIsA ? deltaAWin : deltaBWin,
      favoriteLossDelta: favoriteIsA ? deltaALoss : deltaBLoss,
      underdogWinDelta: favoriteIsA ? deltaBWin : deltaAWin,
      underdogLossDelta: favoriteIsA ? deltaBLoss : deltaALoss,
    };
  }, [competition, match, players]);
  const showExpectedPreview = Boolean(
    expectedPreview &&
      !expectedPreviewDismissed &&
      match?.status === "pending" &&
      submissions.length === 0 &&
      frames.every((frame) => frame.winner_side === 0)
  );

  const requestLeagueReschedule = async (targetDate: string) => {
    const client = supabase;
    if (!client || !match || !rescheduleTargetDates.includes(targetDate)) return;
    setRequestingReschedule(true);
    try {
      const { data: { session } } = await withOperationTimeout(client.auth.getSession(), "Checking your session", 12_000);
      if (!session) { setMessage("Your session has expired. Please sign in again."); return; }
      const response = await withOperationTimeout(fetch("/api/fixture-deadline-cases", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ action: "request-reschedule", matchId: match.id, requestedWeek: targetDate, note: `${rescheduleReason.trim()} — ${rescheduleDetails.trim()}` }),
      }), "Sending the reschedule request", 15_000);
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.ok) { setMessage(payload?.error || "Could not send the reschedule request."); return; }
      setDeadlinePolicy((previous) => previous?.reschedule ? { ...previous, reschedule: { ...previous.reschedule, pendingWeek: targetDate, availableWeeks: [] } } : previous);
      setInfoModal({
        title: "Fixture change request sent",
        description: `The Super User will review your request for the week beginning ${rescheduleWeekLabel(targetDate)}. The move isn’t confirmed until approved, and the original final deadline does not change.`,
      });
      setReturnToFixturesAfterInfo(true);
      await logAudit("league_reschedule_requested", {
        entityType: "match", entityId: match.id, summary: `Player requested the week beginning ${rescheduleWeekLabel(targetDate)}.`,
        meta: { competitionId: match.competition_id, originalScheduledFor: deadlineScheduledFor, requestedScheduledFor: targetDate },
      });
    } catch {
      setMessage("The app could not confirm the request. Refresh this fixture to check before trying again.");
    } finally {
      setRequestingReschedule(false);
    }
  };

  const openRescheduleConfirmation = (targetDate: string) => {
    if (!rescheduleTargetDates.includes(targetDate)) return;
    if (!rescheduleReason.trim()) {
      setMessage("Select the exceptional reason for requesting a different fixture week.");
      return;
    }
    if (rescheduleDetails.trim().length < 5) {
      setMessage("Briefly explain the reason for the request. Medical details are not required.");
      return;
    }
    setConfirmModal({
      title: "Request a different week?",
      description: `Ask the Super User to approve the week beginning ${rescheduleWeekLabel(targetDate)}. This does not extend the original final deadline. Reason: ${rescheduleReason.trim()} — ${rescheduleDetails.trim()}.`,
      confirmLabel: "Send request",
      onConfirm: async () => {
        setConfirmModal(null);
        await requestLeagueReschedule(targetDate);
      },
    });
  };

  const rescheduleAsDeadlineDecision = async () => {
    const client = supabase;
    if (!client || !match || !adminRescheduleDate || !admin.isSuper) return;
    setConfirmModal(null);
    setAdminRescheduleError(null);
    setAdminRescheduling(true);
    try {
      const sessionResult = await withOperationTimeout(client.auth.getSession(), "Checking your session", 12_000);
      const accessToken = sessionResult.data.session?.access_token;
      if (!accessToken) {
        setAdminRescheduleError("Your session has expired. Please sign in again.");
        return;
      }
      const response = await withOperationTimeout(fetch("/api/admin/league-deadline-review", {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ matchId: match.id, requestedScheduledFor: adminRescheduleDate }),
      }), "Rescheduling the fixture", 30_000);
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        setAdminRescheduleError(payload?.error || "The fixture could not be rescheduled. Please try again.");
        return;
      }
      setInfoModal({
        title: "Fixture Rescheduled",
        description: `The players have another opportunity to play in the game week beginning ${new Date(`${adminRescheduleDate}T12:00:00`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}. The fixture remains marked as rescheduled in its original week and is now open in the new week.`,
      });
      setMatch((current) => current ? { ...current, status: "pending", winner_player_id: null } : current);
      setDeadlinePolicy((current) => current?.reschedule ? { ...current, reschedule: { ...current.reschedule, pendingWeek: null, approvedWeek: adminRescheduleDate, availableWeeks: [] } } : current);
      setFrames(isFixedRackLeague ? Array.from({ length: match.best_of }, (_, index) => createEmptyFrame(index + 1)) : [createEmptyFrame(1)]);
      setSubmissions((current) => current.map((submission) => submission.status === "pending" ? { ...submission, status: "rejected" } : submission));
      setAdminRescheduleDate("");
    } catch (error) {
      setAdminRescheduleError(error instanceof Error ? error.message : "The fixture could not be rescheduled. Please try again.");
    } finally {
      setAdminRescheduling(false);
    }
  };

  const assignOpeningBreaker = async (playerId: string) => {
    const client = supabase;
    if (!client || !match) return;
    setAssigningBreaker(true);
    const { data, error } = await client
      .from("matches")
      .update({ opening_break_player_id: playerId })
      .eq("id", match.id)
      .select("opening_break_player_id")
      .single();
    if (error) {
      setMessage(error.message);
    } else if (data) {
      setMatch((prev) => (prev ? { ...prev, opening_break_player_id: data.opening_break_player_id } : prev));
    }
    setAssigningBreaker(false);
  };

  const setWinner = (idx: number, side: 0 | 1 | 2) => {
    const next = [...frames];
    next[idx] = { ...next[idx], winner_side: side };
    if (match && side !== 0 && idx === next.length - 1) {
      if (isFixedRackLeague) {
        if (next.length < match.best_of) next.push(createEmptyFrame(next.length + 1));
        setFrames(next);
        scheduleLivePoolSave(next);
        return;
      }
      const t1 = next.filter((f) => f.winner_side === 1).length;
      const t2 = next.filter((f) => f.winner_side === 2).length;
      const target = firstToWin(match.best_of);
      const hasWinner = t1 >= target || t2 >= target;
      const hasUnfilled = next.some((f) => f.winner_side === 0);
      if (!hasWinner && !hasUnfilled) {
        next.push(createEmptyFrame(next.length + 1));
      }
    }
    setFrames(next);
    scheduleLivePoolSave(next);
  };

  const setFlag = (idx: number, field: "break_and_run" | "run_out_against_break", value: boolean) => {
    if (isSnooker) return;
    if (!premium.loading && !premium.unlocked) {
      setMessage("Break & Run and Run Out are Premium features.");
      return;
    }
    const next = [...frames];
    const other = field === "break_and_run" ? "run_out_against_break" : "break_and_run";
    next[idx] = {
      ...next[idx],
      [field]: value,
      [other]: value ? false : next[idx][other],
    };
    setFrames(next);
    scheduleLivePoolSave(next);
  };

  const setSnookerNumberField = (
    idx: number,
    field: "team1_points" | "team2_points",
    rawValue: string
  ) => {
    const safe = Math.max(0, Number.parseInt(rawValue || "0", 10) || 0);
    setFrames((prev) => {
      const next = [...prev];
      next[idx] = { ...next[idx], [field]: safe };
      return next;
    });
  };

  const setSnookerBreakValuesField = (
    idx: number,
    field: "breaks_over_30_team1_values_text" | "breaks_over_30_team2_values_text",
    rawValue: string
  ) => {
    setFrames((prev) => {
      const next = [...prev];
      next[idx] = { ...next[idx], [field]: rawValue };
      return next;
    });
  };

  const endSnookerFrame = (idx: number) => {
    if (!match || !teams) return;
    setFrames((prev) => {
      const next = [...prev];
      const frame = next[idx];
      const parsed1 = parseBreakValues(frame.breaks_over_30_team1_values_text);
      if (!parsed1.ok) {
        setInfoModal({ title: "Invalid Break Values", description: parsed1.error });
        return prev;
      }
      const parsed2 = parseBreakValues(frame.breaks_over_30_team2_values_text);
      if (!parsed2.ok) {
        setInfoModal({ title: "Invalid Break Values", description: parsed2.error });
        return prev;
      }
      const valid1 = validateBreaksAgainstPoints(teams.team1Label, frame.team1_points, parsed1.values);
      if (!valid1.ok) {
        setInfoModal({ title: "Invalid Break Values", description: valid1.error });
        return prev;
      }
      const valid2 = validateBreaksAgainstPoints(teams.team2Label, frame.team2_points, parsed2.values);
      if (!valid2.ok) {
        setInfoModal({ title: "Invalid Break Values", description: valid2.error });
        return prev;
      }
      if (frame.team1_points === frame.team2_points) {
        setInfoModal({
          title: "Frame Score Needed",
          description: "Frame points are level. Enter a winning score before ending this frame.",
        });
        return prev;
      }
      const winnerSide: 1 | 2 = frame.team1_points > frame.team2_points ? 1 : 2;
      next[idx] = { ...frame, winner_side: winnerSide };
      if (idx === next.length - 1) {
        const t1 = next.filter((f) => f.winner_side === 1).length;
        const t2 = next.filter((f) => f.winner_side === 2).length;
        const target = firstToWin(match.best_of);
        const hasWinner = t1 >= target || t2 >= target;
        if (!hasWinner) next.push(createEmptyFrame(next.length + 1));
      }
      return next;
    });
  };

  const addFrame = () => {
    if (isByeMatch || isArchived) return;
    if (isFixedRackLeague && match && frames.length >= match.best_of) return;
    setFrames((prev) => [...prev, createEmptyFrame(prev.length + 1)]);
  };

  const clearFrames = () => {
    if (isByeMatch || isArchived) return;
    setFrames(
      isFixedRackLeague && match
        ? Array.from({ length: match.best_of }, (_, index) => createEmptyFrame(index + 1))
        : [createEmptyFrame(1)]
    );
  };

  const buildFullResultRows = (sourceFrames: FrameInput[] = frames) => {
    if (!match || !teams) return { ok: false as const, error: "Match is not ready." };
    const rows: Array<{
      match_id: string;
      frame_number: number;
      winner_player_id: string | null;
      break_and_run: boolean;
      run_out_against_break: boolean;
      is_walkover_award: boolean;
      team1_points: number;
      team2_points: number;
      breaks_over_30_team1_values: number[];
      breaks_over_30_team2_values: number[];
      breaks_over_30_team1: number;
      breaks_over_30_team2: number;
      high_break_team1: number;
      high_break_team2: number;
    }> = [];
    let breakRunTeam1 = 0;
    let breakRunTeam2 = 0;
    let runOutTeam1 = 0;
    let runOutTeam2 = 0;

    for (const f of sourceFrames) {
      if (f.winner_side === 0) continue;
      const parsed1 = parseBreakValues(f.breaks_over_30_team1_values_text);
      if (!parsed1.ok) return { ok: false as const, error: parsed1.error };
      const parsed2 = parseBreakValues(f.breaks_over_30_team2_values_text);
      if (!parsed2.ok) return { ok: false as const, error: parsed2.error };
      const valid1 = validateBreaksAgainstPoints(teams.team1Label, f.team1_points, parsed1.values);
      if (!valid1.ok) return { ok: false as const, error: valid1.error };
      const valid2 = validateBreaksAgainstPoints(teams.team2Label, f.team2_points, parsed2.values);
      if (!valid2.ok) return { ok: false as const, error: valid2.error };
      if (f.break_and_run) {
        if (f.winner_side === 1) breakRunTeam1 += 1;
        if (f.winner_side === 2) breakRunTeam2 += 1;
      }
      if (f.run_out_against_break) {
        if (f.winner_side === 1) runOutTeam1 += 1;
        if (f.winner_side === 2) runOutTeam2 += 1;
      }
      rows.push({
        match_id: match.id,
        frame_number: f.frame_number,
        winner_player_id: f.winner_side === 1 ? teams.team1Rep : f.winner_side === 2 ? teams.team2Rep : null,
        break_and_run: isSnooker ? false : f.break_and_run,
        run_out_against_break: isSnooker ? false : f.run_out_against_break,
        is_walkover_award: false,
        team1_points: isSnooker ? f.team1_points : 0,
        team2_points: isSnooker ? f.team2_points : 0,
        breaks_over_30_team1_values: isSnooker ? parsed1.values : [],
        breaks_over_30_team2_values: isSnooker ? parsed2.values : [],
        breaks_over_30_team1: isSnooker ? parsed1.values.length : 0,
        breaks_over_30_team2: isSnooker ? parsed2.values.length : 0,
        high_break_team1: isSnooker && parsed1.values.length ? Math.max(...parsed1.values) : 0,
        high_break_team2: isSnooker && parsed2.values.length ? Math.max(...parsed2.values) : 0,
      });
    }

    return {
      ok: true as const,
      rows,
      summary: {
        team1Score: rows.filter((r) => r.winner_player_id === teams.team1Rep).length,
        team2Score: rows.filter((r) => r.winner_player_id === teams.team2Rep).length,
        breakRunTeam1,
        breakRunTeam2,
        runOutTeam1,
        runOutTeam2,
      },
    };
  };

  const persistFrames = async (
    rows: Array<{
      match_id: string;
      frame_number: number;
      winner_player_id: string | null;
      break_and_run: boolean;
      run_out_against_break: boolean;
      is_walkover_award: boolean;
      team1_points: number;
      team2_points: number;
      breaks_over_30_team1_values: number[];
      breaks_over_30_team2_values: number[];
      breaks_over_30_team1: number;
      breaks_over_30_team2: number;
      high_break_team1: number;
      high_break_team2: number;
    }>,
    prepareSubmission = false,
  ) => {
    const client = supabase;
    if (!client || !match) return { ok: false as const, error: "Not ready." };
    const matchIdToSave = match.id;
    const operation = frameSaveQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        try {
          const sessionResult = await withOperationTimeout(client.auth.getSession(), "Checking your session", 12_000);
          const token = sessionResult.data.session?.access_token;
          if (!token) return { ok: false as const, error: "Sign in again before saving this result." };
          const scoreLabel = isSnooker ? "frame" : "rack";
          const response = await withOperationTimeout(
            fetch(`/api/matches/${encodeURIComponent(matchIdToSave)}/frames`, {
              method: "POST",
              headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
              body: JSON.stringify({ rows, cleanupSurplus: !isFixedRackLeague, prepareSubmission }),
            }),
            `${rows.length ? "Saving" : "Clearing"} the ${scoreLabel} score`,
            30_000
          );
          const payload = await response.json().catch(() => ({}));
          if (!response.ok) return { ok: false as const, error: payload.error || `The ${scoreLabel} score could not be saved.` };
          return { ok: true as const };
        } catch (error) {
          return { ok: false as const, error: error instanceof Error ? error.message : `The ${isSnooker ? "frame" : "rack"} score could not be saved.` };
        }
      });
    frameSaveQueueRef.current = operation.then(() => undefined, () => undefined);
    return operation;
  };

  const scheduleLivePoolSave = (nextFrames: FrameInput[]) => {
    if (isSnooker || !admin.isAdmin || !match || !teams || isArchived || isByeMatch) return;
    latestLivePoolFramesRef.current = nextFrames;
    if (livePoolSaveTimerRef.current) window.clearTimeout(livePoolSaveTimerRef.current);
    livePoolSaveTimerRef.current = window.setTimeout(async () => {
      livePoolSaveTimerRef.current = null;
      const client = supabase;
      if (!client || !match) return;
      const built = buildFullResultRows(latestLivePoolFramesRef.current);
      if (!built.ok) return;
      const saved = await persistFrames(built.rows);
      if (!saved.ok) {
        setMessage(`Live score could not be updated: ${saved.error}`);
        return;
      }
      const updated = await client.from("matches").update({ status: "in_progress", winner_player_id: null }).eq("id", match.id);
      if (updated.error) {
        setMessage(`Live score could not be updated: ${updated.error.message}`);
        return;
      }
      setMatch((current) => current ? { ...current, status: "in_progress", winner_player_id: null } : current);
    }, 250);
  };

  const refreshCompetitionCompletion = async () => {
    const client = supabase;
    if (!client || !match) return false;
    if (competition?.is_practice) {
      await client.from("competitions").update({ is_completed: true }).eq("id", match.competition_id);
      return true;
    }
    const allMatches = await client
      .from("matches")
      .select("status")
      .eq("competition_id", match.competition_id)
      .eq("is_archived", false);
    if (allMatches.error || !allMatches.data) return false;
    const done = (allMatches.data as Array<{ status: Match["status"] }>).every((m) => m.status === "complete" || m.status === "bye");
    await client.from("competitions").update({ is_completed: done }).eq("id", match.competition_id);
    return done;
  };

  const advanceKnockoutWinner = async (winnerId: string) => {
    const client = supabase;
    if (!client || !match || !competition) return;
    if (competition.competition_format !== "knockout") return;
    if (!match.round_no || !match.match_no) return;

    const currentRound = match.round_no;
    const currentMatchNo = match.match_no;
    const siblingMatchNo = currentMatchNo % 2 === 1 ? currentMatchNo + 1 : currentMatchNo - 1;

    const siblingRes = await client
      .from("matches")
      .select("id,status,winner_player_id,match_mode,player1_id,player2_id,team1_player1_id,team1_player2_id,team2_player1_id,team2_player2_id")
      .eq("competition_id", match.competition_id)
      .eq("round_no", currentRound)
      .eq("match_no", siblingMatchNo)
      .maybeSingle();
    if (siblingRes.error) return;

    const sibling = siblingRes.data as Match | null;
    if (!sibling) return; // No sibling means this was final round.
    if ((sibling.status !== "complete" && sibling.status !== "bye") || !sibling.winner_player_id) return;

    const nextRound = currentRound + 1;
    const nextMatchNo = Math.ceil(currentMatchNo / 2);
    const currentWinnerSide = resolveWinningSideForMatch({ ...match, winner_player_id: winnerId });
    const siblingWinnerSide = resolveWinningSideForMatch(sibling);

    if (!currentWinnerSide || !siblingWinnerSide) return;

    const round1CountRes = await client
      .from("matches")
      .select("id", { count: "exact", head: true })
      .eq("competition_id", match.competition_id)
      .eq("round_no", 1);
    const round1MatchCount = round1CountRes.count ?? 1;
    const bracketSize = round1MatchCount * 2;
    const totalRounds = Math.max(1, Math.log2(bracketSize));
    const bestOfNext = getNextRoundBestOf(totalRounds, nextRound, match.best_of, competition.knockout_round_best_of);

    const currentWinnerSinglesId = currentWinnerSide === 1 ? match.player1_id : match.player2_id;
    const siblingWinnerSinglesId = siblingWinnerSide === 1 ? sibling.player1_id : sibling.player2_id;

    const currentWinnerTeam = currentWinnerSide === 1
      ? { p1: match.team1_player1_id, p2: match.team1_player2_id }
      : { p1: match.team2_player1_id, p2: match.team2_player2_id };
    const siblingWinnerTeam = siblingWinnerSide === 1
      ? { p1: sibling.team1_player1_id, p2: sibling.team1_player2_id }
      : { p1: sibling.team2_player1_id, p2: sibling.team2_player2_id };

    const isCurrentFirst = currentMatchNo % 2 === 1;
    const teamA = isCurrentFirst ? currentWinnerTeam : siblingWinnerTeam;
    const teamB = isCurrentFirst ? siblingWinnerTeam : currentWinnerTeam;
    const singlesA = isCurrentFirst ? currentWinnerSinglesId : siblingWinnerSinglesId;
    const singlesB = isCurrentFirst ? siblingWinnerSinglesId : currentWinnerSinglesId;

    const openingBreakSeed = `${match.competition_id}:${nextRound}:${nextMatchNo}`;
    const openingBreakerCandidates = match.match_mode === "doubles"
      ? [teamA.p1, teamA.p2, teamB.p1, teamB.p2].filter((playerId): playerId is string => Boolean(playerId))
      : [singlesA, singlesB].filter((playerId): playerId is string => Boolean(playerId));
    const openingBreaker = competition.app_assign_opening_break && openingBreakerCandidates.length
      ? openingBreakerCandidates[stableIndexFromSeed(openingBreakSeed, openingBreakerCandidates.length)] ?? null
      : null;
    const handicapStarts = competition.handicap_enabled && competition.sport_type === "snooker" && singlesA && singlesB
      ? calculateSnookerHandicapStarts(
          players.find((player) => player.id === singlesA)?.snooker_handicap,
          players.find((player) => player.id === singlesB)?.snooker_handicap
        )
      : { team1: 0, team2: 0 };

    const nextRowPayload = match.match_mode === "doubles"
      ? {
          competition_id: match.competition_id,
          round_no: nextRound,
          match_no: nextMatchNo,
          best_of: bestOfNext,
          status: "pending" as const,
          match_mode: "doubles" as const,
          player1_id: null,
          player2_id: null,
          team1_player1_id: teamA.p1,
          team1_player2_id: teamA.p2,
          team2_player1_id: teamB.p1,
          team2_player2_id: teamB.p2,
          winner_player_id: null,
          opening_break_player_id: openingBreaker,
          team1_handicap_start: 0,
          team2_handicap_start: 0,
        }
      : {
          competition_id: match.competition_id,
          round_no: nextRound,
          match_no: nextMatchNo,
          best_of: bestOfNext,
          status: "pending" as const,
          match_mode: "singles" as const,
          player1_id: singlesA,
          player2_id: singlesB,
          team1_player1_id: null,
          team1_player2_id: null,
          team2_player1_id: null,
          team2_player2_id: null,
          winner_player_id: null,
          opening_break_player_id: openingBreaker,
          team1_handicap_start: handicapStarts.team1,
          team2_handicap_start: handicapStarts.team2,
        };

    const existingRes = await client
      .from("matches")
      .select("id,status")
      .eq("competition_id", match.competition_id)
      .eq("round_no", nextRound)
      .eq("match_no", nextMatchNo)
      .maybeSingle();
    if (existingRes.error) return;

    if (existingRes.data?.id) {
      await client.from("matches").update(nextRowPayload).eq("id", existingRes.data.id);
      return;
    }
    await client.from("matches").insert(nextRowPayload);
  };

  const applyRatingsIfNeeded = async (winnerSide: 1 | 2, options?: { isWalkover?: boolean }) => {
    const client = supabase;
    if (!client || !match || !competition || options?.isWalkover) return;
    if (isByeMatch) return;
    if (match.match_mode === "doubles") return;
    if (competition.is_practice) return;

    const keys = ratingKeysForSport(competition.sport_type);
    const matchRead = await client
      .from("matches")
      .select(
        "id,status,match_mode,player1_id,player2_id,team1_player1_id,team1_player2_id,team2_player1_id,team2_player2_id,rating_applied_at"
      )
      .eq("id", match.id)
      .maybeSingle();
    if (matchRead.error || !matchRead.data) return;
    if (matchRead.data.rating_applied_at) return;
    if (matchRead.data.status === "bye") return;

    const walkoverCheck = await client
      .from("frames")
      .select("frame_number", { count: "exact", head: true })
      .eq("match_id", match.id)
      .eq("is_walkover_award", true);
    if ((walkoverCheck.count ?? 0) > 0) return;

    const team1Ids =
      matchRead.data.match_mode === "doubles"
        ? [matchRead.data.team1_player1_id, matchRead.data.team1_player2_id].filter(Boolean) as string[]
        : [matchRead.data.player1_id].filter(Boolean) as string[];
    const team2Ids =
      matchRead.data.match_mode === "doubles"
        ? [matchRead.data.team2_player1_id, matchRead.data.team2_player2_id].filter(Boolean) as string[]
        : [matchRead.data.player2_id].filter(Boolean) as string[];

    if (!team1Ids.length || !team2Ids.length) return;

    const uniqueIds = [...new Set([...team1Ids, ...team2Ids])];
    const playerRes = await client
      .from("players")
      .select("id,rating_pool,rating_snooker,peak_rating_pool,peak_rating_snooker,rated_matches_pool,rated_matches_snooker")
      .in("id", uniqueIds);
    if (playerRes.error || !playerRes.data) return;

    const playerMapById = new Map((playerRes.data as Player[]).map((p) => [p.id, p]));
    const team1Ratings = team1Ids.map((id) => playerMapById.get(id)?.[keys.rating] ?? 1000);
    const team2Ratings = team2Ids.map((id) => playerMapById.get(id)?.[keys.rating] ?? 1000);
    const team1Matches = team1Ids.map((id) => playerMapById.get(id)?.[keys.matches] ?? 0);
    const team2Matches = team2Ids.map((id) => playerMapById.get(id)?.[keys.matches] ?? 0);

    const team1AvgRating = team1Ratings.reduce((a, b) => a + b, 0) / team1Ratings.length;
    const team2AvgRating = team2Ratings.reduce((a, b) => a + b, 0) / team2Ratings.length;
    const team1AvgMatches = team1Matches.reduce((a, b) => a + b, 0) / team1Matches.length;
    const team2AvgMatches = team2Matches.reduce((a, b) => a + b, 0) / team2Matches.length;

    const expectedTeam1 = expectedScore(team1AvgRating, team2AvgRating);
    const actualTeam1 = winnerSide === 1 ? 1 : 0;
    const k = Math.max(kFactor(team1AvgRating, team1AvgMatches), kFactor(team2AvgRating, team2AvgMatches));
    const deltaTeam1 = Math.round(k * (actualTeam1 - expectedTeam1));
    const deltaTeam2 = -deltaTeam1;

    for (const pid of team1Ids) {
      const p = playerMapById.get(pid);
      if (!p) continue;
      const current = p[keys.rating] ?? 1000;
      const next = Math.max(100, current + deltaTeam1);
      const peak = Math.max(p[keys.peak] ?? 1000, next);
      const played = (p[keys.matches] ?? 0) + 1;
      await client.from("players").update({ [keys.rating]: next, [keys.peak]: peak, [keys.matches]: played }).eq("id", pid);
    }

    for (const pid of team2Ids) {
      const p = playerMapById.get(pid);
      if (!p) continue;
      const current = p[keys.rating] ?? 1000;
      const next = Math.max(100, current + deltaTeam2);
      const peak = Math.max(p[keys.peak] ?? 1000, next);
      const played = (p[keys.matches] ?? 0) + 1;
      await client.from("players").update({ [keys.rating]: next, [keys.peak]: peak, [keys.matches]: played }).eq("id", pid);
    }

    await client
      .from("matches")
      .update({
        rating_applied_at: new Date().toISOString(),
        rating_delta_team1: deltaTeam1,
        rating_delta_team2: deltaTeam2,
        elo_team1_before: team1AvgRating,
        elo_team2_before: team2AvgRating,
        elo_team1_after: Math.max(100, team1AvgRating + deltaTeam1),
        elo_team2_after: Math.max(100, team2AvgRating + deltaTeam2),
        expected_team1_probability: expectedTeam1,
      })
      .eq("id", match.id);

    await logAudit("rating_applied", {
      entityType: "match",
      entityId: match.id,
      summary: `Ratings updated (pool): team1 ${deltaTeam1 >= 0 ? "+" : ""}${deltaTeam1}, team2 ${
        deltaTeam2 >= 0 ? "+" : ""
      }${deltaTeam2}.`,
      meta: { competitionId: match.competition_id, sport: competition.sport_type, deltaTeam1, deltaTeam2 },
    });
  };

  const saveProgress = async (goBack: boolean, options?: { silent?: boolean }) => {
    const silent = options?.silent ?? false;
    if (livePoolSaveTimerRef.current) {
      window.clearTimeout(livePoolSaveTimerRef.current);
      livePoolSaveTimerRef.current = null;
    }
    if (isArchived) {
      if (!silent) setMessage("This match is archived. Restore it to edit.");
      return;
    }
    if (isByeMatch) {
      if (goBack && match) router.push(`/competitions/${match.competition_id}`);
      return;
    }
    const client = supabase;
    if (!client || !match || !teams) return;
    if (!silent) {
      setSaving(true);
      setSavingStage("Saving rack progress…");
    }
    if (!silent) setMessage(null);

    const rows = [];
    for (const f of frames) {
      const parsed1 = parseBreakValues(f.breaks_over_30_team1_values_text);
      const parsed2 = parseBreakValues(f.breaks_over_30_team2_values_text);
      if (!parsed1.ok) {
        if (!silent) {
          setSaving(false);
          setSavingStage(null);
          setInfoModal({
            title: "Invalid Break Values",
            description: parsed1.error,
          });
        }
        return;
      }
      if (!parsed2.ok) {
        if (!silent) {
          setSaving(false);
          setSavingStage(null);
          setInfoModal({
            title: "Invalid Break Values",
            description: parsed2.error,
          });
        }
        return;
      }
      const valid1 = validateBreaksAgainstPoints(teams.team1Label, f.team1_points, parsed1.values);
      if (!valid1.ok) {
        if (!silent) {
          setSaving(false);
          setSavingStage(null);
          setInfoModal({ title: "Invalid Break Values", description: valid1.error });
        }
        return;
      }
      const valid2 = validateBreaksAgainstPoints(teams.team2Label, f.team2_points, parsed2.values);
      if (!valid2.ok) {
        if (!silent) {
          setSaving(false);
          setSavingStage(null);
          setInfoModal({ title: "Invalid Break Values", description: valid2.error });
        }
        return;
      }
      rows.push({
      match_id: match.id,
      frame_number: f.frame_number,
      winner_player_id: f.winner_side === 1 ? teams.team1Rep : f.winner_side === 2 ? teams.team2Rep : null,
      break_and_run: isSnooker ? false : f.break_and_run,
      run_out_against_break: isSnooker ? false : f.run_out_against_break,
      is_walkover_award: false,
      team1_points: isSnooker ? f.team1_points : 0,
      team2_points: isSnooker ? f.team2_points : 0,
      breaks_over_30_team1_values: isSnooker ? parsed1.values : [],
      breaks_over_30_team2_values: isSnooker ? parsed2.values : [],
      breaks_over_30_team1: isSnooker ? parsed1.values.length : 0,
      breaks_over_30_team2: isSnooker ? parsed2.values.length : 0,
      high_break_team1: isSnooker && parsed1.values.length ? Math.max(...parsed1.values) : 0,
      high_break_team2: isSnooker && parsed2.values.length ? Math.max(...parsed2.values) : 0,
      });
    }

    const save = await persistFrames(rows);
    if (!save.ok) {
      if (!silent) {
        setSaving(false);
        setSavingStage(null);
        setMessage(save.error);
      }
      return;
    }

    const update = await withOperationTimeout(
      client.from("matches").update({ status: "in_progress", winner_player_id: null }).eq("id", match.id),
      "Updating the fixture"
    ).catch((error) => ({ error: { message: error instanceof Error ? error.message : "The fixture could not be updated." } }));
    if (update.error) {
      if (!silent) {
        setSaving(false);
        setSavingStage(null);
        setMessage(update.error.message);
      }
      return;
    }

    await refreshCompetitionCompletion();
    await logAudit("match_progress_saved", {
      entityType: "match",
      entityId: match.id,
      summary: `Progress saved at ${wins.team1}-${wins.team2}.`,
      meta: { competitionId: match.competition_id },
    });
    if (!silent) {
      setSaving(false);
      setSavingStage(null);
    }
    if (goBack) router.replace(`/competitions/${match.competition_id}`);
    else if (!silent) setMessage("Progress saved.");
  };

  const saveResult = async () => {
    if (completionInFlightRef.current) return;
    if (livePoolSaveTimerRef.current) {
      window.clearTimeout(livePoolSaveTimerRef.current);
      livePoolSaveTimerRef.current = null;
    }
    const showSaveError = (description: string) => {
      setMessage(description);
      setInfoModal({ title: "Result not saved", description });
    };
    if (isArchived) {
      showSaveError("This match is archived. Restore it to edit.");
      return;
    }
    if (isByeMatch) return;
    const client = supabase;
    if (!client || !match || !teams || !competition) return;
    const target = firstToWin(match.best_of);
    const winnerSide: 0 | 1 | 2 = isFixedRackLeague
      ? completedRackCount === match.best_of
        ? wins.team1 > wins.team2 ? 1 : 2
        : 0
      : wins.team1 >= target ? 1 : wins.team2 >= target ? 2 : 0;
    if (winnerSide === 0) {
      showSaveError(
        isFixedRackLeague
          ? `All ${match.best_of} racks must have a winner because every rack counts as one league point.`
          : `Best of ${match.best_of}: first to ${target} wins.`
      );
      return;
    }

    completionInFlightRef.current = true;
    setSaving(true);
    setSavingStage(`Saving all ${match.best_of} ${isSnooker ? "frames" : "racks"}…`);
    setMessage(null);

    try {
      const rows = [];
      for (const f of frames) {
        const parsed1 = parseBreakValues(f.breaks_over_30_team1_values_text);
        const parsed2 = parseBreakValues(f.breaks_over_30_team2_values_text);
        if (!parsed1.ok) {
          setInfoModal({
            title: "Invalid Break Values",
            description: parsed1.error,
          });
          return;
        }
        if (!parsed2.ok) {
          setInfoModal({
            title: "Invalid Break Values",
            description: parsed2.error,
          });
          return;
        }
        const valid1 = validateBreaksAgainstPoints(teams.team1Label, f.team1_points, parsed1.values);
        if (!valid1.ok) {
          setInfoModal({ title: "Invalid Break Values", description: valid1.error });
          return;
        }
        const valid2 = validateBreaksAgainstPoints(teams.team2Label, f.team2_points, parsed2.values);
        if (!valid2.ok) {
          setInfoModal({ title: "Invalid Break Values", description: valid2.error });
          return;
        }
        rows.push({
          match_id: match.id,
          frame_number: f.frame_number,
          winner_player_id: f.winner_side === 1 ? teams.team1Rep : f.winner_side === 2 ? teams.team2Rep : null,
          break_and_run: isSnooker ? false : f.break_and_run,
          run_out_against_break: isSnooker ? false : f.run_out_against_break,
          is_walkover_award: false,
          team1_points: isSnooker ? f.team1_points : 0,
          team2_points: isSnooker ? f.team2_points : 0,
          breaks_over_30_team1_values: isSnooker ? parsed1.values : [],
          breaks_over_30_team2_values: isSnooker ? parsed2.values : [],
          breaks_over_30_team1: isSnooker ? parsed1.values.length : 0,
          breaks_over_30_team2: isSnooker ? parsed2.values.length : 0,
          high_break_team1: isSnooker && parsed1.values.length ? Math.max(...parsed1.values) : 0,
          high_break_team2: isSnooker && parsed2.values.length ? Math.max(...parsed2.values) : 0,
        });
      }
      const save = await persistFrames(rows);
      if (!save.ok) {
        showSaveError(save.error);
        return;
      }

      const winnerId = winnerSide === 1 ? teams.team1Rep : teams.team2Rep;
      const winnerName = winnerSide === 1 ? teams.team1Label : teams.team2Label;
      setSavingStage("Confirming the match result…");
      const update = await withOperationTimeout(
        client.from("matches").update({ status: "complete", winner_player_id: winnerId }).eq("id", match.id),
        "Confirming the match result"
      );
      if (update.error) {
        showSaveError(update.error.message);
        return;
      }

      setMatch((prev) => (prev ? { ...prev, status: "complete", winner_player_id: winnerId } : prev));
      setSavingStage("Result saved. Returning to the competition…");
      // The score and winner are already committed at this point. Do not keep
      // the player trapped on the result screen while idempotent follow-up work
      // (ratings, bracket progression and audit) completes.
      void withOperationTimeout(
        (async () => {
          await applyRatingsIfNeeded(winnerSide);
          if (winnerId) await advanceKnockoutWinner(winnerId);
          await refreshCompetitionCompletion();
          await logAudit("match_completed", {
            entityType: "match",
            entityId: match.id,
            summary: `Match completed. Winner: ${winnerName}.`,
            meta: { competitionId: match.competition_id, score: `${wins.team1}-${wins.team2}` },
          });
          const session = await client.auth.getSession();
          const token = session.data.session?.access_token;
          if (token) await fetch("/api/results/approved-emails", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ matchId: match.id }), keepalive: true });
        })(),
        "Finalising ratings and the league table",
        25_000
      ).catch(() => undefined);
      router.replace(`/competitions/${match.competition_id}`);
    } catch (error) {
      showSaveError(error instanceof Error ? error.message : "Failed to complete match.");
    } finally {
      completionInFlightRef.current = false;
      setSaving(false);
      setSavingStage(null);
    }
  };

  const awardWalkover = async (winnerSide: 1 | 2) => {
    if (isArchived) {
      setMessage("This match is archived. Restore it to edit.");
      return;
    }
    if (isByeMatch) return;
    const client = supabase;
    if (!client || !match || !teams || !competition) return;
    const winnerName = winnerSide === 1 ? teams.team1Label : teams.team2Label;

    const winnerId = winnerSide === 1 ? teams.team1Rep : teams.team2Rep;
    if (!winnerId) {
      setMessage("Unable to resolve winner player.");
      return;
    }

    if (isMastersLeagueFixture) {
      if (!admin.isSuper || !["pending", "in_progress"].includes(match.status)) return;
      setSaving(true);
      setMessage(null);
      try {
        const token = (await client.auth.getSession()).data.session?.access_token;
        if (!token) throw new Error("Sign in again before awarding a walkover.");
        const response = await fetch("/api/admin/masters-walkover", {
          method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ matchId: match.id, winnerId }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "The walkover could not be recorded.");
        setMastersWalkoverRecorded(true);
        setMatch({ ...match, status: "complete", winner_player_id: winnerId });
        router.replace(walkoverReturnPath(result.awarded, result.emails));
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "The walkover could not be recorded.");
      } finally { setSaving(false); }
      return;
    }

    setSaving(true);
    setMessage(null);

    const awardedRackCount = isFixedRackLeague ? match.best_of : 1;
    const save = await persistFrames(Array.from({ length: awardedRackCount }, (_, index) => ({
      match_id: match.id,
      frame_number: index + 1,
      winner_player_id: winnerId,
      break_and_run: false,
      run_out_against_break: false,
      is_walkover_award: true,
      team1_points: 0,
      team2_points: 0,
      breaks_over_30_team1_values: [],
      breaks_over_30_team2_values: [],
      breaks_over_30_team1: 0,
      breaks_over_30_team2: 0,
      high_break_team1: 0,
      high_break_team2: 0,
    })));
    if (!save.ok) {
      setSaving(false);
      setMessage(save.error);
      return;
    }

    const update = await client.from("matches").update({ status: "complete", winner_player_id: winnerId }).eq("id", match.id);
    if (update.error) {
      setSaving(false);
      setMessage(update.error.message);
      return;
    }

    await advanceKnockoutWinner(winnerId);
    const competitionDone = await refreshCompetitionCompletion();
    await logAudit("match_walkover_awarded", {
      entityType: "match",
      entityId: match.id,
      summary: isFixedRackLeague ? `${match.best_of}-0 forfeit awarded to ${winnerName}.` : `Walkover awarded to ${winnerName}.`,
      meta: { competitionId: match.competition_id, awardedScore: isFixedRackLeague ? `${match.best_of}-0` : "walkover" },
    });
    setSaving(false);
    if (competitionDone) {
      const params = new URLSearchParams({
        complete: "1",
        event: competition.name,
        winner: winnerSide === 1 ? teams.team1Label : teams.team2Label,
      });
      router.push(`/?${params.toString()}`);
      return;
    }
    router.push(`/competitions/${match.competition_id}`);
  };

  const voidFixtureAsSuperUser = async () => {
    if (supabase && match) {
      const pending = await supabase.from("masters_walkover_requests").select("match_id").eq("match_id", match.id).eq("status", "pending").limit(1);
      if (pending.error || pending.data?.length) { setMessage("Check Walkovers awaiting review before voiding this fixture."); return; }
    }
    const client = supabase;
    if (!client || !match || !admin.isSuper || !admin.userId) return;
    setSaving(true);
    setMessage(null);
    const wipeFrames = await client.from("frames").delete().eq("match_id", match.id);
    if (wipeFrames.error) {
      setSaving(false);
      setMessage(wipeFrames.error.message);
      return;
    }
    const rejectSubmissions = await client
      .from("result_submissions")
      .update({
        status: "rejected",
        reviewed_by_user_id: admin.userId,
        reviewed_at: new Date().toISOString(),
        note: "Fixture voided by Super User override.",
      })
      .eq("match_id", match.id)
      .neq("status", "rejected");
    if (rejectSubmissions.error) {
      setSaving(false);
      setMessage(rejectSubmissions.error.message);
      return;
    }
    const update = await client.from("matches").update({ status: "complete", winner_player_id: null }).eq("id", match.id);
    if (update.error) {
      setSaving(false);
      setMessage(update.error.message);
      return;
    }
    await logAudit("match_voided_by_super_user", {
      entityType: "match",
      entityId: match.id,
      summary: "Fixture voided by Super User override.",
      meta: { competitionId: match.competition_id },
    });
    setFrames(
      isFixedRackLeague
        ? Array.from({ length: match.best_of }, (_, index) => createEmptyFrame(index + 1))
        : [createEmptyFrame(1)]
    );
    setSubmissions((prev) =>
      prev.map((submission) =>
        submission.status === "rejected"
          ? submission
          : {
              ...submission,
              status: "rejected",
              reviewed_by_user_id: admin.userId,
              reviewed_at: new Date().toISOString(),
              note: "Fixture voided by Super User override.",
            }
      )
    );
    setMatch((prev) => (prev ? { ...prev, status: "complete", winner_player_id: null } : prev));
    setSaving(false);
    setInfoModal({ title: "Fixture Voided", description: "This fixture has been marked void. No points are awarded." });
  };

  async function retryWalkoverEmails(correctRackScoring = false) {
    if (!supabase || !match || !admin.isSuper || !isSavedMastersWalkover || saving) return;
    setSaving(true);
    setWalkoverEmailStatus(correctRackScoring ? "Sending corrected emails…" : "Retrying failed emails…");
    try {
      const token = (await supabase.auth.getSession()).data.session?.access_token;
      if (!token) throw new Error("Sign in again before retrying emails.");
      const response = await fetch("/api/admin/masters-walkover", {
        method: "PUT", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ matchId: match.id, correctRackScoring }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "The emails could not be retried.");
      const { accepted, failed, noEmail } = result.emails;
      setWalkoverEmailStatus(accepted || failed || noEmail ? [
        accepted ? `${accepted} ${accepted === 1 ? "email was" : "emails were"} accepted by Resend.` : "",
        failed ? `${failed} ${failed === 1 ? "email still needs" : "emails still need"} attention.` : "",
        noEmail ? `${noEmail} ${noEmail === 1 ? "player has" : "players have"} no email address.` : "",
      ].filter(Boolean).join(" ") : correctRackScoring ? "No previous walkover emails need this correction." : "No failed walkover emails to retry.");
    } catch (error) {
      setWalkoverEmailStatus(error instanceof Error ? error.message : "The emails could not be retried.");
    } finally { setSaving(false); }
  }

  const reopenFixtureAsSuperUser = async () => {
    const client = supabase;
    if (!client || !match || !admin.isSuper || !admin.userId) return;
    setSaving(true);
    setMessage(null);
    const wipeFrames = await client.from("frames").delete().eq("match_id", match.id);
    if (wipeFrames.error) {
      setSaving(false);
      setMessage(wipeFrames.error.message);
      return;
    }
    const rejectSubmissions = await client
      .from("result_submissions")
      .update({
        status: "rejected",
        reviewed_by_user_id: admin.userId,
        reviewed_at: new Date().toISOString(),
        note: "Fixture reopened by Super User override.",
      })
      .eq("match_id", match.id)
      .neq("status", "rejected");
    if (rejectSubmissions.error) {
      setSaving(false);
      setMessage(rejectSubmissions.error.message);
      return;
    }
    const update = await client.from("matches").update({ status: "pending", winner_player_id: null }).eq("id", match.id);
    if (update.error) {
      setSaving(false);
      setMessage(update.error.message);
      return;
    }
    await logAudit("match_reopened_by_super_user", {
      entityType: "match",
      entityId: match.id,
      summary: "Fixture reopened by Super User override.",
      meta: { competitionId: match.competition_id },
    });
    setFrames(
      isFixedRackLeague
        ? Array.from({ length: match.best_of }, (_, index) => createEmptyFrame(index + 1))
        : [createEmptyFrame(1)]
    );
    setSubmissions((prev) =>
      prev.map((submission) =>
        submission.status === "rejected"
          ? submission
          : {
              ...submission,
              status: "rejected",
              reviewed_by_user_id: admin.userId,
              reviewed_at: new Date().toISOString(),
              note: "Fixture reopened by Super User override.",
            }
      )
    );
    setMatch((prev) => (prev ? { ...prev, status: "pending", winner_player_id: null } : prev));
    setMastersWalkoverRecorded(false);
    setConfirmEditComplete(true);
    setSaving(false);
    setInfoModal({ title: "Fixture Reopened", description: "This fixture has been reopened for correction." });
  };

  const archiveMatch = async () => {
    const client = supabase;
    if (!client || !match) return;
    const res = await client.from("matches").update({ is_archived: true }).eq("id", match.id);
    if (res.error) {
      setMessage(res.error.message);
      return;
    }
    await logAudit("match_archived", {
      entityType: "match",
      entityId: match.id,
      summary: "Match archived.",
      meta: { competitionId: match.competition_id },
    });
    setMatch({ ...match, is_archived: true });
  };

  const restoreMatch = async () => {
    const client = supabase;
    if (!client || !match) return;
    const res = await client.from("matches").update({ is_archived: false }).eq("id", match.id);
    if (res.error) {
      setMessage(res.error.message);
      return;
    }
    await logAudit("match_restored", {
      entityType: "match",
      entityId: match.id,
      summary: "Match restored.",
      meta: { competitionId: match.competition_id },
    });
    setMatch({ ...match, is_archived: false });
  };

  const deleteMatch = async () => {
    const client = supabase;
    if (!client || !match) return;
    const practiceCompetitionId = competition?.is_practice ? match.competition_id : null;
    const clearSubmissions = await client.from("result_submissions").delete().eq("match_id", match.id);
    if (clearSubmissions.error) {
      setMessage(clearSubmissions.error.message);
      return;
    }
    const wipe = await client.from("frames").delete().eq("match_id", match.id);
    if (wipe.error) {
      setMessage(wipe.error.message);
      return;
    }
    const del = await client.from("matches").delete().eq("id", match.id).select("id").maybeSingle();
    if (del.error) {
      setMessage(del.error.message);
      return;
    }
    if (!del.data?.id) {
      setMessage("Match was not deleted. Check role permissions for this account.");
      return;
    }
    if (practiceCompetitionId) {
      const competitionDelete = await client.from("competitions").delete().eq("id", practiceCompetitionId);
      if (competitionDelete.error) {
        setMessage(`Match deleted, but practice competition cleanup failed: ${competitionDelete.error.message}`);
        return;
      }
    }
    await logAudit("match_deleted", {
      entityType: "match",
      entityId: match.id,
      summary: "Match deleted permanently.",
      meta: { competitionId: match.competition_id, deletedPracticeCompetition: Boolean(practiceCompetitionId) },
    });
    if (practiceCompetitionId) {
      router.push("/events");
      return;
    }
    router.push(`/competitions/${match.competition_id}`);
  };

  const submitDetailedResult = async () => {
    const showSubmitModal = (description: string, title = "Submit Result") => setInfoModal({ title, description });
    if (admin.isAdmin || completionInFlightRef.current) return;
    if (!match || !teams) return;
    if (!viewerCanEditThisMatch) {
      showSubmitModal("You can only submit the full result for your own fixture. Other fixtures are view only.");
      return;
    }
    if (!participantResultEntryOpen) {
      showSubmitModal(resultEntryState === "too_early" && leagueFixtureWindow
        ? `Result entry opens on ${leagueFixtureWindow.opensAt.toLocaleString()}.`
        : "This fixture is closed for result entry.");
      return;
    }
    if (userPendingSubmission) {
      showSubmitModal("You already have a pending submission for this match. This match is locked until an administrator reviews it.");
      return;
    }
    if (userApprovedSubmission) {
      showSubmitModal("Your submitted result has already been approved. This match is locked.");
      return;
    }
    if (!canSaveResult) {
      showSubmitModal(
        isFixedRackLeague
          ? `Enter a winner for all ${match.best_of} racks. Every rack counts as one league point.`
          : `Best of ${match.best_of}: first to ${firstToWin(match.best_of)} wins.`
      );
      return;
    }
    const built = buildFullResultRows();
    if (!built.ok) {
      showSubmitModal(built.error, "Invalid Result");
      return;
    }
    const client = supabase;
    if (!client || !admin.userId) {
      showSubmitModal("You must be signed in.");
      return;
    }
    completionInFlightRef.current = true;
    setSaving(true);
    setSavingStage(`Saving all ${match.best_of} ${isSnooker ? "frames" : "racks"}…`);
    try {
      const save = await persistFrames(built.rows, true);
      if (!save.ok) {
        showSubmitModal(save.error);
        return;
      }
      const existingPending = await withOperationTimeout(
        client.from("result_submissions").select("id").eq("match_id", match.id).eq("submitted_by_user_id", admin.userId).eq("status", "pending").limit(1).maybeSingle(),
        "Checking for an existing submission"
      );
      if (existingPending.error) {
        showSubmitModal(existingPending.error.message);
        return;
      }
      if (existingPending.data?.id) {
        showSubmitModal("This result has already been submitted and is waiting for review.", "Already submitted");
        return;
      }
      setSavingStage("Submitting the result for approval…");
      const res = await withOperationTimeout(
        client
          .from("result_submissions")
          .insert({
            match_id: match.id,
            submitted_by_user_id: admin.userId,
            team1_score: isSnooker && built.rows.length === 1 ? built.rows[0].team1_points : built.summary.team1Score,
            team2_score: isSnooker && built.rows.length === 1 ? built.rows[0].team2_points : built.summary.team2Score,
            break_and_run: built.summary.breakRunTeam1 + built.summary.breakRunTeam2 > 0,
            run_out_against_break: built.summary.runOutTeam1 + built.summary.runOutTeam2 > 0,
            break_and_run_team1: built.summary.breakRunTeam1,
            break_and_run_team2: built.summary.breakRunTeam2,
            run_out_against_break_team1: built.summary.runOutTeam1,
            run_out_against_break_team2: built.summary.runOutTeam2,
            status: "pending",
          })
          .select("*")
          .single(),
        "Submitting the result"
      );
      if (res.error || !res.data) {
        showSubmitModal(res.error?.message ?? "Failed to submit result.");
        return;
      }
      setSubmissions((prev) => [res.data as ResultSubmission, ...prev]);
      setSavingStage("Comparing both players’ submissions…");
      const session = await withOperationTimeout(client.auth.getSession(), "Checking your session", 12_000);
      const accessToken = session.data.session?.access_token;
      let autoApproved = false;
      let autoApprovedWinnerSide: 1 | 2 | null = null;
      if (accessToken) {
        const comparisonResponse = await withOperationTimeout(fetch("/api/results/auto-approve", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
          body: JSON.stringify({ matchId: match.id }),
        }), "Comparing both players’ submissions");
        const comparisonPayload = (await comparisonResponse.json().catch(() => ({}))) as { autoApproved?: boolean; winnerSide?: 1 | 2; error?: string };
        if (comparisonResponse.ok && comparisonPayload.autoApproved) {
          autoApproved = true;
          autoApprovedWinnerSide = comparisonPayload.winnerSide ?? null;
        }
      }
      await logAudit("result_submitted_for_approval", {
        entityType: "match",
        entityId: match.id,
        summary: `Full result submitted ${teams.team1Label} ${built.summary.team1Score}-${built.summary.team2Score} ${teams.team2Label}.`,
        meta: { competitionId: match.competition_id },
      });
      setRedirectAfterInfo(true);
      if (autoApproved && autoApprovedWinnerSide) {
        const winnerId = autoApprovedWinnerSide === 1 ? teams.team1Rep : teams.team2Rep;
        setMatch((current) => current ? { ...current, status: "complete", winner_player_id: winnerId } : current);
        setSubmissions((current) => current.map((submission) => ({ ...submission, status: "approved" })));
        showSubmitModal("Both players submitted the same score, so the result has been approved automatically. The organiser will see it for information.", "Result agreed and approved");
      } else {
        showSubmitModal("Result submitted. If your opponent submits the same score it will be approved automatically; otherwise the organiser will review it.", "Submitted");
      }
    } catch (error) {
      showSubmitModal(error instanceof Error ? error.message : "The result could not be submitted.");
    } finally {
      completionInFlightRef.current = false;
      setSaving(false);
      setSavingStage(null);
    }
  };

  const applySubmission = async (submission: ResultSubmission) => {
    const showReviewModal = (description: string, title = "Review Submission") => setInfoModal({ title, description });
    if (!match || !teams || !competition) return;
    if (admin.isAdmin && !admin.isSuper && !canAdminReviewThisMatch) {
      showReviewModal("You can only approve submissions for your location.");
      return;
    }
    if (admin.isAdmin && !admin.isSuper && isSubmissionEscalated(submission.submitted_at)) {
      showReviewModal("This submission is older than 72 hours and has been escalated to the Super User.");
      return;
    }
    const client = supabase;
    if (!client || !admin.userId || !match) return;
    if (isFixedRackLeague && submission.team1_score + submission.team2_score !== match.best_of) {
      showReviewModal(
        `This league result must total exactly ${match.best_of} racks because every rack is played and scores one point. Reject it and ask the player to correct the score.`,
        "Invalid League Score"
      );
      return;
    }
    const winnerSide: 1 | 2 = submission.team1_score > submission.team2_score ? 1 : 2;
    const winnerId = winnerSide === 1 ? teams.team1Rep : teams.team2Rep;
    if (!winnerId) {
      showReviewModal("Unable to resolve winner.");
      return;
    }
    const existingFrameRows = await client
      .from("frames")
      .select("frame_number,winner_player_id,is_walkover_award")
      .eq("match_id", match.id)
      .order("frame_number", { ascending: true });
    if (existingFrameRows.error) {
      showReviewModal(existingFrameRows.error.message || "Unable to read submitted frame detail.");
      return;
    }
    let existingFrames = (existingFrameRows.data ?? []).filter((r) => !r.is_walkover_award);
    // A fixed-rack league submission is a complete score claim. Rebuild its rack
    // rows from the submission being approved so an earlier conflicting claim
    // cannot determine the league points.
    if ((isFixedRackLeague || (isSnooker && !submission.submitted_by_user_id)) && existingFrames.length) {
      existingFrames = [];
    }
    let rows: Array<{
      match_id: string;
      frame_number: number;
      winner_player_id: string | null;
      break_and_run: boolean;
      run_out_against_break: boolean;
      is_walkover_award: boolean;
      team1_points: number;
      team2_points: number;
      breaks_over_30_team1_values: number[];
      breaks_over_30_team2_values: number[];
      breaks_over_30_team1: number;
      breaks_over_30_team2: number;
      high_break_team1: number;
      high_break_team2: number;
    }> = [];
    if (!existingFrames.length && isSnooker) {
      rows.push({
        match_id: match.id,
        frame_number: 1,
        winner_player_id: winnerId,
        break_and_run: false,
        run_out_against_break: false,
        is_walkover_award: false,
        team1_points: submission.team1_score,
        team2_points: submission.team2_score,
        breaks_over_30_team1_values: [],
        breaks_over_30_team2_values: [],
        breaks_over_30_team1: 0,
        breaks_over_30_team2: 0,
        high_break_team1: 0,
        high_break_team2: 0,
      });
      const save = await persistFrames(rows);
      if (!save.ok) {
        showReviewModal(save.error);
        return;
      }
    } else if (!existingFrames.length) {
      let idx = 1;
      const br1 = Math.min(submission.break_and_run_team1 ?? 0, submission.team1_score);
      const br2 = Math.min(submission.break_and_run_team2 ?? 0, submission.team2_score);
      const ro1 = Math.min(submission.run_out_against_break_team1 ?? 0, submission.team1_score);
      const ro2 = Math.min(submission.run_out_against_break_team2 ?? 0, submission.team2_score);
      for (let i = 0; i < submission.team1_score; i += 1) {
        rows.push({
          match_id: match.id,
          frame_number: idx++,
          winner_player_id: teams.team1Rep,
          break_and_run: isSnooker ? false : i < br1,
          run_out_against_break: isSnooker ? false : i < ro1,
          is_walkover_award: false,
          team1_points: 0,
          team2_points: 0,
          breaks_over_30_team1_values: [],
          breaks_over_30_team2_values: [],
          breaks_over_30_team1: 0,
          breaks_over_30_team2: 0,
          high_break_team1: 0,
          high_break_team2: 0,
        });
      }
      for (let i = 0; i < submission.team2_score; i += 1) {
        rows.push({
          match_id: match.id,
          frame_number: idx++,
          winner_player_id: teams.team2Rep,
          break_and_run: isSnooker ? false : i < br2,
          run_out_against_break: isSnooker ? false : i < ro2,
          is_walkover_award: false,
          team1_points: 0,
          team2_points: 0,
          breaks_over_30_team1_values: [],
          breaks_over_30_team2_values: [],
          breaks_over_30_team1: 0,
          breaks_over_30_team2: 0,
          high_break_team1: 0,
          high_break_team2: 0,
        });
      }
      const save = await persistFrames(rows);
      if (!save.ok) {
        showReviewModal(save.error);
        return;
      }
    } else {
      rows = existingFrames.map((r) => ({
        match_id: match.id,
        frame_number: r.frame_number,
        winner_player_id: r.winner_player_id,
        break_and_run: false,
        run_out_against_break: false,
        is_walkover_award: false,
        team1_points: 0,
        team2_points: 0,
        breaks_over_30_team1_values: [],
        breaks_over_30_team2_values: [],
        breaks_over_30_team1: 0,
        breaks_over_30_team2: 0,
        high_break_team1: 0,
        high_break_team2: 0,
      }));
    }
    const update = await client
      .from("matches")
      .update({ status: "complete", winner_player_id: winnerId })
      .eq("id", match.id);
    if (update.error) {
      showReviewModal(update.error.message || "Unable to update match status. This submission was not applied.");
      return;
    }
    const verifyMatch = await client
      .from("matches")
      .select("id,status,winner_player_id")
      .eq("id", match.id)
      .maybeSingle();
    if (verifyMatch.error || !verifyMatch.data || verifyMatch.data.status !== "complete") {
      showReviewModal("Submission could not be finalized on the match record. Please try again.");
      return;
    }
    const approvedSubmission = await client
      .from("result_submissions")
      .update({
        status: "approved",
        reviewed_by_user_id: admin.userId,
        reviewed_at: new Date().toISOString(),
      })
      .eq("id", submission.id);
    if (approvedSubmission.error) {
      showReviewModal(approvedSubmission.error.message || "Unable to mark submission approved.");
      return;
    }
    const verifySubmission = await client
      .from("result_submissions")
      .select("id,status")
      .eq("id", submission.id)
      .maybeSingle();
    if (verifySubmission.error || !verifySubmission.data || verifySubmission.data.status !== "approved") {
      showReviewModal("Submission approval could not be verified. Please refresh and try again.");
      return;
    }
    const reviewedAt = new Date().toISOString();
    const superseded = await client
      .from("result_submissions")
      .update({
        status: "rejected",
        reviewed_by_user_id: admin.userId,
        reviewed_at: reviewedAt,
        note: "Superseded by the organiser-approved submission.",
      })
      .eq("match_id", match.id)
      .eq("status", "pending")
      .neq("id", submission.id);
    if (superseded.error) {
      showReviewModal(superseded.error.message || "The result was approved, but the conflicting submission could not be closed.");
      return;
    }
    await applyRatingsIfNeeded(winnerSide);
    if (winnerId) await advanceKnockoutWinner(winnerId);
    await refreshCompetitionCompletion();
    if (!existingFrames.length) {
      setFrames(
        rows.map((r) => ({
          frame_number: r.frame_number,
          winner_side: r.winner_player_id === teams.team1Rep ? 1 : r.winner_player_id === teams.team2Rep ? 2 : 0,
          break_and_run: r.break_and_run,
          run_out_against_break: r.run_out_against_break,
          team1_points: r.team1_points,
          team2_points: r.team2_points,
          breaks_over_30_team1_values_text: (r.breaks_over_30_team1_values ?? []).join(", "),
          breaks_over_30_team2_values_text: (r.breaks_over_30_team2_values ?? []).join(", "),
        }))
      );
    }
    setMatch((prev) => (prev ? { ...prev, status: "complete", winner_player_id: winnerId } : prev));
    setSubmissions((prev) => prev.map((s) => (
      s.id === submission.id
        ? { ...s, status: "approved" }
        : s.match_id === match.id && s.status === "pending"
          ? { ...s, status: "rejected", note: "Superseded by the organiser-approved submission." }
          : s
    )));
    await logAudit("result_approved", {
      entityType: "result_submission",
      entityId: submission.id,
      summary: `Submission approved for match ${match.id}.`,
      meta: { matchId: match.id, competitionId: match.competition_id },
    });
    const session = await client.auth.getSession();
    const token = session.data.session?.access_token;
    if (token) await fetch("/api/results/approved-emails", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ matchId: match.id }) }).catch(() => undefined);
    router.push("/results");
  };

  const rejectSubmission = async (submission: ResultSubmission, reason: string, comment: string) => {
    const showReviewModal = (description: string, title = "Review Submission") => setInfoModal({ title, description });
    const client = supabase;
    if (!client || !admin.userId || !match) return;
    if (admin.isAdmin && !admin.isSuper && !canAdminReviewThisMatch) {
      showReviewModal("You can only reject submissions for your location.");
      return;
    }
    if (admin.isAdmin && !admin.isSuper && isSubmissionEscalated(submission.submitted_at)) {
      showReviewModal("This submission is older than 72 hours and has been escalated to the Super User.");
      return;
    }
    const note = comment.trim() ? `${reason}: ${comment.trim()}` : reason;
    const rejected = await client
      .from("result_submissions")
      .update({
        status: "rejected",
        reviewed_by_user_id: admin.userId,
        reviewed_at: new Date().toISOString(),
        note,
      })
      .eq("id", submission.id);
    if (rejected.error) {
      showReviewModal(rejected.error.message || "Unable to reject submission.");
      return;
    }
    setSubmissions((prev) => prev.map((s) => (s.id === submission.id ? { ...s, status: "rejected" } : s)));
    await logAudit("result_rejected", {
      entityType: "result_submission",
      entityId: submission.id,
      summary: `Submission rejected for match ${match.id}.`,
      meta: { matchId: match.id, competitionId: match.competition_id },
    });
    router.push("/results");
  };

  const isSubmissionEscalated = (submittedAt: string) => reviewNowMs - Date.parse(submittedAt) > 72 * 60 * 60 * 1000;
  const canAdminReviewThisMatch = admin.isSuper || !competition?.location_id || (adminLocationId && competition.location_id === adminLocationId);

  return (
    <main className="min-h-screen bg-slate-100 p-6">
      <div className="mx-auto max-w-4xl space-y-4">
        <RequireAuth>
          <ScreenHeader
            title={rescheduleJourney ? "Request a different week" : "Match"}
            eyebrow={rescheduleJourney ? "Fixture reschedule" : "Match"}
            subtitle={rescheduleJourney ? "Request an exceptional change to the playing week. No score is being entered." : "Live scoring and result submission."}
            warnOnNavigate={!rescheduleJourney && !isByeMatch && !isArchived && canEditFrames}
            warnMessage="Progress may be lost if not saved. Leave this match anyway?"
            actions={
              <button
                type="button"
                onClick={openDisplay}
                className="rounded-full border border-slate-300 bg-white px-4 py-2 text-slate-700 hover:bg-slate-50"
              >
                Open Display
              </button>
            }
          />

          {loading ? <p className="rounded-xl border border-slate-200 bg-white p-4">Loading match...</p> : null}
          {!loading && rescheduleJourney ? (
            <section className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-amber-950 shadow-sm">
              <p className="font-bold">You are requesting a fixture-week change.</p>
              <p className="mt-1 text-sm">Choose the reason and preferred week below. This does not enter or submit a match score.</p>
            </section>
          ) : null}
          {!loading && loadError ? (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950">
              <p>{loadError}</p>
              <button
                type="button"
                onClick={() => setLoadAttempt((attempt) => attempt + 1)}
                className="mt-3 rounded-xl border border-amber-700 bg-amber-700 px-4 py-2 text-sm font-bold text-white"
              >
                Try again
              </button>
            </div>
          ) : null}
          <MessageModal message={message} onClose={() => setMessage(null)} />

          {match && competition && teams ? (
            <>
              <div className={`${cardClass} flex flex-wrap items-center gap-2`}>
                <button
                  type="button"
                  onClick={openDisplay}
                  className={buttonSecondaryClass}
                >
                  Open Display (TV Mode)
                </button>
                {canAdminManageMatch ? (
                  <>
                    {isArchived ? (
                      <button
                        type="button"
                        onClick={restoreMatch}
                        disabled={adminReviewOnly}
                        className={buttonSuccessClass}
                      >
                        Restore Match
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          setConfirmModal({
                            title: "Archive Match",
                            description: "Archive this match? It will be hidden from fixtures and live views, but all stats are retained.",
                            confirmLabel: "Archive",
                            onConfirm: async () => {
                              await archiveMatch();
                              setConfirmModal(null);
                            },
                          })
                        }
                        disabled={adminReviewOnly}
                        className={buttonSecondaryClass}
                      >
                        Archive Match
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        setConfirmModal({
                          title: "Delete Match Permanently",
                          description: "This will delete all frames and permanently remove stats tied to this match. Continue?",
                          confirmLabel: "Delete Match",
                          tone: "danger",
                          onConfirm: async () => {
                            await deleteMatch();
                            setConfirmModal(null);
                          },
                        })
                      }
                      disabled={adminReviewOnly}
                      className={buttonDangerClass}
                    >
                      Delete Match
                    </button>
                  </>
                ) : null}
              </div>
              {isArchived ? (
                <section className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-amber-900">
                  This match is archived. Stats are retained, but the match is hidden from fixtures and live views.
                </section>
              ) : null}
              {match.status === "complete" && !confirmEditComplete && !adminReviewOnly && !isSavedMastersWalkover ? (
                <section className="rounded-2xl border border-amber-300 bg-amber-50 p-4 shadow-sm">
                  <p className="text-amber-900">
                    This match is already complete. Are you sure you want to edit it?
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => router.push(`/competitions/${match.competition_id}`)}
                      className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 hover:bg-slate-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmEditComplete(true)}
                      className="rounded-xl bg-amber-700 px-3 py-2 text-sm font-medium text-white"
                    >
                      Yes, edit match
                    </button>
                  </div>
                </section>
              ) : null}

              {match.status !== "complete" || confirmEditComplete || adminReviewOnly || isSavedMastersWalkover ? (
                <>
              <section className={cardClass}>
                <p className="text-sm text-slate-600">Round {match.round_no ?? 1} · Match {match.match_no ?? 1}</p>
                <div className="mt-1 flex flex-wrap items-center gap-3 text-3xl font-semibold text-slate-900">
                  <div className="flex items-center gap-2">
                    {teams.team1Rep && avatarMap.get(teams.team1Rep) ? (
                      <img loading="lazy" decoding="async"
                        src={avatarMap.get(teams.team1Rep) ?? ""}
                        alt={teams.team1Label}
                        className="h-8 w-8 rounded-full object-cover"
                      />
                    ) : null}
                    <span>{teams.team1Label}</span>
                  </div>
                  <span>vs</span>
                  <div className="flex items-center gap-2">
                    {teams.team2Rep && avatarMap.get(teams.team2Rep) ? (
                      <img loading="lazy" decoding="async"
                        src={avatarMap.get(teams.team2Rep) ?? ""}
                        alt={teams.team2Label}
                        className="h-8 w-8 rounded-full object-cover"
                      />
                    ) : null}
                    <span>{teams.team2Label}</span>
                  </div>
                </div>
                <p className="mt-1 text-slate-700">
                  {isFixedRackLeague
                    ? `All ${match.best_of} racks are played · one league point per rack won`
                    : `Best of ${match.best_of} ${competition.sport_type === "snooker" ? "frames" : "racks"}`}
                </p>
                {isFixedRackLeague ? (
                  <p className="mt-2 rounded-lg border border-lime-200 bg-lime-50 px-3 py-2 text-sm text-lime-950">
                    Fixture weeks start on Monday at 1pm. See the playing and submission cut-offs below. {isMastersLeagueFixture ? "The Super User may award a 3–0 walkover for a genuine concession or no-show." : `A genuine no-show or arrival more than 15 minutes late can be awarded ${match.best_of}-0 by the organiser.`} If neither player made sufficient effort, the fixture can be voided with no points.
                  </p>
                ) : null}
                {fixtureContacts.length ? (
                  <div className="mt-3 rounded-xl border border-sky-200 bg-sky-50 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm font-semibold text-sky-950">Arrange this fixture</p>
                      <span className="text-xs text-sky-800">Visible only to fixture players and competition managers</span>
                    </div>
                    <div className="mt-3 grid gap-2 sm:grid-cols-2">
                      {fixtureContacts.filter((contact) => admin.isAdmin || contact.playerId !== viewerLinkedPlayerId).map((contact) => (
                        <div key={contact.playerId} className="rounded-lg border border-sky-200 bg-white p-3">
                          <p className="font-semibold text-slate-950">{contact.name}</p>
                          <div className="mt-2 flex flex-wrap gap-2 text-sm">
                            {contact.phone ? <a href={`tel:${contact.phone}`} className="rounded-full bg-emerald-700 px-3 py-1.5 font-medium text-white">Call {contact.phone}</a> : null}
                            {contact.phone ? <a href={whatsappContactHref(contact.phone, `Hi ${contact.name}, it’s about our ${competition.name} fixture.`)} target="_blank" rel="noreferrer" className="rounded-full bg-green-600 px-3 py-1.5 font-medium text-white">WhatsApp</a> : null}
                            {contact.email ? <a href={`mailto:${contact.email}`} className="rounded-full border border-sky-300 bg-sky-50 px-3 py-1.5 font-medium text-sky-900">Email</a> : null}
                            {!contact.phone && !contact.email ? <span className="text-slate-500">No contact details provided yet.</span> : null}
                          </div>
                          {contact.email ? <p className="mt-2 break-all text-xs text-slate-600">{contact.email}</p> : null}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
                <p className="mt-1 text-slate-700">Status: {getMatchStatusLabel(match)}</p>
                {isHandicappedSnookerMatch ? (
                  <div className="mt-2 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900">
                    <p className="font-bold text-sky-950">{formatMatchHandicapStart(teams.team1Label, teams.team2Label, match.team1_handicap_start, match.team2_handicap_start)}</p>
                    <p className="mt-1">This is the start for this match. Maximum start is capped at {MAX_SNOOKER_START}. Enter the final adjusted frame scores including this handicap, not the raw points scored from scratch.</p>
                  </div>
                ) : null}
                {competition.app_assign_opening_break || openingBreakerName ? (
                  <p className="mt-1 text-slate-700">
                    Opening breaker: {openingBreakerName ? `${openingBreakerName} *` : "App assigned"}
                  </p>
                ) : (
                  <div className={`mt-2 ${subtleCardClass}`}>
                    <p className="text-sm font-medium text-slate-700">Select opening breaker</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={assigningBreaker || adminReviewOnly}
                        onClick={() => teams?.team1Rep && assignOpeningBreaker(teams.team1Rep)}
                        className={buttonSecondaryClass}
                      >
                        {teams?.team1Label ?? "Team 1"}
                      </button>
                      <button
                        type="button"
                        disabled={assigningBreaker || adminReviewOnly}
                        onClick={() => teams?.team2Rep && assignOpeningBreaker(teams.team2Rep)}
                        className={buttonSecondaryClass}
                      >
                        {teams?.team2Label ?? "Team 2"}
                      </button>
                    </div>
                  </div>
                )}
                {fixtureBooking ? (
                  <p className="mt-2 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-sm font-semibold text-sky-950">
                    Table booked: {fixtureBookingLabel(fixtureBooking)}
                  </p>
                ) : null}
                {isSavedMastersWalkover ? (
                  <div className="mt-2 space-y-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">
                    <p className="font-semibold">Walkover: {match.winner_player_id === teams.team1Rep ? teams.team1Label : teams.team2Label} wins {mastersAwardScore}. {competition.sport_type === "snooker" ? "No league points." : "Three racks awarded, one point per rack."} No Elo change.</p>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" onClick={() => router.push(canAdminManageMatch ? "/outstanding-fixtures" : "/my-fixtures")} className={buttonSecondaryClass}>Back to fixtures</button>
                      {admin.isSuper && !isArchived ? <button type="button" disabled={saving} className={buttonSecondaryClass} onClick={() => retryWalkoverEmails()}>Retry failed walkover emails</button> : null}
                      {admin.isSuper && !isArchived && competition.sport_type !== "snooker" ? <button type="button" disabled={saving} className={buttonSecondaryClass} onClick={() => setConfirmModal({
                        title: "Send rack-scoring correction?", description: "Only players who were sent outdated wording for this walkover will receive the correction. The saved result and Elo are unchanged.", confirmLabel: "Send correction",
                        onConfirm: async () => { setConfirmModal(null); await retryWalkoverEmails(true); },
                      })}>Send rack-scoring correction</button> : null}
                      {admin.isSuper && !isArchived ? <button type="button" disabled={saving} className={buttonSecondaryClass} onClick={() => setConfirmModal({
                        title: "Reopen saved walkover?", description: "This removes the awarded result and reopens the fixture for correction.", confirmLabel: "Reopen fixture",
                        onConfirm: async () => { setConfirmModal(null); await reopenFixtureAsSuperUser(); },
                      })}>Reopen fixture</button> : null}
                    </div>
                    {walkoverEmailStatus ? <p role="status">{walkoverEmailStatus}</p> : null}
                  </div>
                ) : isByeMatch ? (
                  <p className="mt-2 text-sm text-slate-700">This match is a BYE. The Winner auto-advanced.</p>
                ) : (
                  canAdminManageMatch ? (
                    adminReviewOnly && pendingSubmissionForReview ? (
                      <p className="mt-1 text-slate-700">
                        Submitted score (awaiting review): {pendingSubmissionForReview.team1_score} - {pendingSubmissionForReview.team2_score}
                      </p>
                    ) : (
                      <p className="mt-1 text-slate-700">Current score: {wins.team1} - {wins.team2}</p>
                    )
                  ) : null
                )}
                {adminReviewOnly ? (
                  <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                    Review mode: this match has a pending submission. Approve or reject below. Match scoring is locked.
                  </p>
                ) : null}
                {isVoidedMatch ? (
                  <p className="mt-2 rounded-lg border border-slate-200 bg-slate-100 px-3 py-2 text-sm text-slate-700">
                    This fixture is void. No points are awarded unless the Super User reopens or overrides it.
                  </p>
                ) : null}
              </section>

              {canEditFrames ? (
                <>
                  {matchWinnerLabel ? (
                    <p className="rounded-xl border border-emerald-300 bg-emerald-50 p-3 text-emerald-900">
                      Winner: <strong>{matchWinnerLabel}</strong>. Save and complete the match.
                    </p>
                  ) : null}
                  <section className="space-y-3">
                    {frames.map((frame, idx) => (
                      <article key={frame.frame_number} className={cardClass}>
                        <p className="text-xl font-semibold text-slate-900">{competition.sport_type === "snooker" ? "Frame" : "Rack"} {frame.frame_number}</p>
                        {isSnooker ? (
                          <>
                            <div className="mt-2 grid gap-3 sm:grid-cols-2">
                              <label className="text-sm text-slate-700">
                                {teams.team1Label} points
                                <input
                                  type="number"
                                  min={0}
                                  className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                                  value={frame.team1_points}
                                  onChange={(e) => setSnookerNumberField(idx, "team1_points", e.target.value)}
                                />
                              </label>
                              <label className="text-sm text-slate-700">
                                {teams.team2Label} points
                                <input
                                  type="number"
                                  min={0}
                                  className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                                  value={frame.team2_points}
                                  onChange={(e) => setSnookerNumberField(idx, "team2_points", e.target.value)}
                                />
                              </label>
                              <label className="text-sm text-slate-700">
                                {teams.team1Label} breaks over 30 values
                                <input
                                  type="text"
                                  className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                                  placeholder="e.g. 34, 57, 102"
                                  value={frame.breaks_over_30_team1_values_text}
                                  onChange={(e) => setSnookerBreakValuesField(idx, "breaks_over_30_team1_values_text", e.target.value)}
                                />
                              </label>
                              <label className="text-sm text-slate-700">
                                {teams.team2Label} breaks over 30 values
                                <input
                                  type="text"
                                  className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                                  placeholder="e.g. 41, 68"
                                  value={frame.breaks_over_30_team2_values_text}
                                  onChange={(e) => setSnookerBreakValuesField(idx, "breaks_over_30_team2_values_text", e.target.value)}
                                />
                              </label>
                            </div>
                            <p className="mt-2 text-xs text-slate-600">
                              Enter each break over 30 as comma-separated values. The highest break cannot exceed that player&apos;s frame points.
                            </p>
                            <div className="mt-3 flex items-center gap-2">
                              <button type="button" onClick={() => endSnookerFrame(idx)} className={buttonSecondaryClass}>
                                End frame
                              </button>
                              {frame.winner_side !== 0 ? (
                                <span className="text-sm text-slate-600">
                                  Winner: {frame.winner_side === 1 ? teams.team1Label : teams.team2Label}
                                </span>
                              ) : (
                                <span className="text-sm text-slate-600">Enter points and end the frame.</span>
                              )}
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="mt-2 grid gap-2 sm:grid-cols-2">
                              <label className="flex items-center gap-2">
                                <input type="checkbox" checked={frame.winner_side === 1} onChange={(e) => setWinner(idx, e.target.checked ? 1 : 0)} />
                                <span>{teams.team1Label}</span>
                              </label>
                              <label className="flex items-center gap-2">
                                <input type="checkbox" checked={frame.winner_side === 2} onChange={(e) => setWinner(idx, e.target.checked ? 2 : 0)} />
                                <span>{teams.team2Label}</span>
                              </label>
                            </div>

                            <div className="mt-3 grid gap-2 sm:grid-cols-2">
                              <label className="flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  checked={frame.break_and_run}
                                  disabled={frame.run_out_against_break}
                                  onChange={(e) => setFlag(idx, "break_and_run", e.target.checked)}
                                />
                                <span>Break &amp; Run</span>
                              </label>
                              <label className="flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  checked={frame.run_out_against_break}
                                  disabled={frame.break_and_run}
                                  onChange={(e) => setFlag(idx, "run_out_against_break", e.target.checked)}
                                />
                                <span>Run Out (Against Break)</span>
                              </label>
                            </div>
                            {!premium.loading && !premium.unlocked ? (
                              <p className="mt-2 rounded-md bg-amber-100 px-2 py-1 text-xs font-semibold text-amber-900">
                                Premium: Break &amp; Run / Run Out tracking
                              </p>
                            ) : null}
                          </>
                        )}
                      </article>
                    ))}
                  </section>

                  {saving && savingStage ? (
                    <div role="status" aria-live="polite" className="rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-sm font-semibold text-sky-900">
                      {savingStage} Please keep this screen open.
                    </div>
                  ) : null}

                  <div className="flex flex-wrap gap-2">
                    {!isFixedRackLeague ? (
                      <button type="button" onClick={addFrame} className={buttonSecondaryClass}>
                        Add {competition.sport_type === "snooker" ? "frame" : "rack"}
                      </button>
                    ) : null}
                    {admin.isAdmin ? (
                      <>
                        <button type="button" onClick={() => saveProgress(false)} disabled={saving} className={buttonSecondaryClass}>
                          Save progress
                        </button>
                        <button type="button" onClick={() => saveProgress(true)} disabled={saving} className={buttonSecondaryClass}>
                          Save &amp; Back
                        </button>
                        <button type="button" onClick={saveResult} disabled={saving || !canSaveResult} className={buttonSuccessClass}>
                          {saving ? savingStage ?? "Saving…" : "Save + Complete Match"}
                        </button>
                        {(!isMastersLeagueFixture || (admin.isSuper && ["pending", "in_progress"].includes(match.status))) && ([1, 2] as const).map((side) => {
                          const name = side === 1 ? teams.team1Label : teams.team2Label;
                          const label = isMastersLeagueFixture ? `Award ${mastersAwardScore} walkover` : isFixedRackLeague ? `Award ${match.best_of}-0 forfeit` : "Award walkover";
                          const points = competition.sport_type === "snooker" ? "Neither player receives league points." : "The winner is credited with three racks and the opponent with none. Each awarded rack counts as one point in the table and towards rack difference.";
                          return <button key={side} type="button" onClick={() => setConfirmModal({
                            title: label,
                            description: isMastersLeagueFixture ? `Award ${name} a ${mastersAwardScore} walkover for a genuine concession or no-show? ${points} No playing stats or Elo are recorded. Both players will be emailed where an address is held.` : isFixedRackLeague ? `Award all ${match.best_of} racks to ${name} for a no-show or late-arrival forfeit?` : `Award walkover to ${name}?`,
                            confirmLabel: label,
                            onConfirm: async () => { setConfirmModal(null); await awardWalkover(side); },
                          })} disabled={saving} className={buttonSecondaryClass}>{label} ({name})</button>;
                        })}
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          setConfirmModal({
                            title: "Submit Full Result For Approval",
                            description: `Submit the full ${competition.sport_type === "snooker" ? "frame" : "rack"} result for ${teams.team1Label} vs ${teams.team2Label}? It will be approved automatically if your opponent submits the same score; otherwise the organiser will review it.`,
                            confirmLabel: "Submit result",
                            onConfirm: async () => {
                              setConfirmModal(null);
                              await submitDetailedResult();
                            },
                          })
                        }
                        disabled={saving || !canSaveResult}
                        className={buttonSuccessClass}
                      >
                        {saving ? savingStage ?? "Submitting…" : "Submit full result"}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        setConfirmModal({
                          title: "Clear Entries",
                          description: "Clear all current rack/frame entries?",
                          confirmLabel: "Clear",
                          tone: "danger",
                          onConfirm: () => {
                            clearFrames();
                            setConfirmModal(null);
                          },
                        })
                      }
                      disabled={saving}
                      className={buttonSecondaryClass}
                    >
                      Clear
                    </button>
                  </div>

                  {admin.isSuper ? (
                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                      <p className="text-sm font-semibold text-slate-900">Super User override</p>
                      <p className="mt-1 text-xs text-slate-600">
                        Override an incorrect approval, reopen a voided fixture, or grant extra playing time in exceptional circumstances.
                      </p>
                      <div className="mt-3 flex flex-wrap gap-2">
                        {canGrantPlayingException ? <a href="#playing-exception" onClick={() => setPlayingExceptionOpen(true)} className={buttonSecondaryClass}>Playing exception</a> : null}
                        <button
                          type="button"
                          onClick={() =>
                            setConfirmModal({
                              title: isVoidedMatch ? "Reopen Voided Fixture" : "Reopen Fixture",
                              description: "This will clear stored frames, reject any existing submissions, and reopen the fixture for correction.",
                              confirmLabel: "Reopen fixture",
                              onConfirm: async () => {
                                setConfirmModal(null);
                                await reopenFixtureAsSuperUser();
                              },
                            })
                          }
                          disabled={saving}
                          className={buttonSecondaryClass}
                        >
                          Reopen fixture
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setConfirmModal({
                              title: "Void Fixture",
                              description: "This will void the fixture, clear frames, and reject any submissions. No points will be awarded.",
                              confirmLabel: "Void fixture",
                              tone: "danger",
                              onConfirm: async () => {
                                setConfirmModal(null);
                                await voidFixtureAsSuperUser();
                              },
                            })
                          }
                          disabled={saving}
                          className={buttonDangerClass}
                        >
                          Void fixture
                        </button>
                      </div>
                      {competition.competition_format === "league" && competition.league_schedule_mode !== "one_day" && match.scheduled_for && match.status !== "complete" ? (
                        <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-3">
                          <p className="text-sm font-semibold text-amber-950">Give the players another chance to play</p>
                          <p className="mt-1 text-xs text-amber-900">
                              Move this fixture directly into another future competition game week. For a week outside the four-week window, grant a playing exception covering that week first. Any unapproved score is closed, and the original week will show that the fixture was rescheduled.
                          </p>
                          {availableAdminGameWeeks.length ? (
                            <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
                              <label className="min-w-0 flex-1 text-sm font-medium text-slate-900">
                                New game week
                                <select
                                  value={adminRescheduleDate}
                                  onChange={(event) => { setAdminRescheduleDate(event.target.value); setAdminRescheduleError(null); }}
                                  className="mt-1 w-full rounded-xl border border-amber-300 bg-white px-3 py-2"
                                >
                                  <option value="">Choose a future game week</option>
                                  {availableAdminGameWeeks.map((week) => (
                                    <option key={week.scheduledFor} value={week.scheduledFor}>
                                      Week {week.roundNo} · {new Date(`${week.scheduledFor}T12:00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" })}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              <button
                                type="button"
                                disabled={!adminRescheduleDate || adminRescheduling}
                                onClick={() => {
                                  if (!adminRescheduleDate) return;
                                  setConfirmModal({
                                    title: "Reschedule this fixture?",
                                    description: `Give ${teams.team1Label} and ${teams.team2Label} another opportunity to play in the game week beginning ${new Date(`${adminRescheduleDate}T12:00:00`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}? Any unapproved score will be closed.`,
                                    confirmLabel: "Reschedule fixture",
                                    onConfirm: rescheduleAsDeadlineDecision,
                                  });
                                }}
                                className="rounded-xl border border-amber-800 bg-amber-800 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
                              >
                                {adminRescheduling ? "Rescheduling…" : "Reschedule fixture"}
                              </button>
                            </div>
                          ) : (
                            <p className="mt-2 text-sm text-amber-900">There are no future game weeks available in this competition.</p>
                          )}
                          {adminRescheduleError ? <p role="alert" className="mt-3 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-950">{adminRescheduleError}</p> : null}
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {!canSaveResult ? (
                    <p className="text-sm text-slate-600">
                      {isFixedRackLeague
                        ? `Play all ${match.best_of} racks. Each rack won is one league point.`
                        : `Best of ${match.best_of}: first to ${firstToWin(match.best_of)} wins.`}
                    </p>
                  ) : null}
                </>
              ) : null}
              {isMastersLeagueFixture && viewerCanEditThisMatch && !isByeMatch && !isArchived && !userSubmissionLocked && ["pending", "in_progress"].includes(match.status) ? <WalkoverRequestForm key={match.id} matchId={match.id} /> : null}
              {!admin.loading && !canAdminManageMatch && !isByeMatch && !isArchived ? (
                <section className={`${cardClass} space-y-3`}>
                  <h3 className="text-xl font-semibold text-slate-900">Fixture access</h3>
                  {!viewerCanEditThisMatch ? (
                    <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-900">
                      View only. You can only submit the full result for your own fixture.
                    </div>
                  ) : resultEntryState === "too_early" && leagueFixtureWindow ? (
                    <div className="rounded-xl border border-slate-200 bg-slate-100 px-3 py-2 text-sm text-slate-700">
                      Result entry opens {leagueFixtureWindow.opensAt.toLocaleString()}.
                    </div>
                  ) : participantResultEntryOpen && !userPendingSubmission && !userApprovedSubmission ? (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                      {resultEntryState === "overdue" ? "The deadline has passed, but you can still submit a result from a match you’ve already played until the organiser closes the fixture. " : "Pending. "}
                      Enter the full {competition.sport_type === "snooker" ? "frame" : "rack"} result above, then submit it for approval.
                      {isHandicappedSnookerMatch ? " Use the final adjusted score including the handicap start shown on this fixture." : ""}
                      {playingWindowException ? " Early result entry is open under the temporary travel exception shown above." : ""}
                    </div>
                  ) : null}
                  {userPendingSubmission ? (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                      Submitted {new Date(userPendingSubmission.submitted_at).toLocaleString()}. Waiting for your opponent to enter the same score or for organiser review.
                    </div>
                  ) : null}
                  {isVoidedMatch ? (
                    <div className="rounded-xl border border-slate-200 bg-slate-100 px-3 py-2 text-sm text-slate-700">
                      Void. This fixture was not completed in time or was voided by an administrator. No points are awarded.
                    </div>
                  ) : null}
                  {!isVoidedMatch && userApprovedSubmission ? (
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
                      Approved. Submission approved on {userApprovedSubmission.reviewed_at ? new Date(userApprovedSubmission.reviewed_at).toLocaleString() : "review"}. Match is locked.
                    </div>
                  ) : null}
                  {!userSubmissionLocked && userLatestRejectedSubmission ? (
                    <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-900">
                      Previous submission was rejected.
                      {userLatestRejectedSubmission.note ? ` Reason: ${userLatestRejectedSubmission.note}` : ""}
                      {" "}Please correct and resubmit.
                    </div>
                  ) : null}
                </section>
              ) : null}
              {!admin.loading &&
              (viewerCanEditThisMatch || canAdminManageMatch) &&
              competition?.competition_format === "league" &&
              competition.league_schedule_mode !== "one_day" &&
              match?.scheduled_for &&
              !isByeMatch &&
              !isArchived ? (
                <section className={`${cardClass} space-y-3 border-sky-200 bg-sky-50/50`}>
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-[0.16em] text-sky-800">Fixture deadline rule</p>
                    <h3 className="mt-1 text-xl font-semibold text-slate-900">Four-week playing window</h3>
                  </div>
                  <p className="text-sm text-slate-700">
                    Plan to play in the scheduled week. If there’s an exceptional reason to move the fixture, you can request a different week within the original four-week window.
                  </p>
                  {playingWindowException ? (
                    <div className="rounded-xl border border-cyan-300 bg-cyan-50 px-3 py-2 text-sm text-cyan-950">
                      <p className="font-semibold">Early play permitted until {new Date(`${playingWindowException.expires_on}T12:00:00`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}.</p>
                      <p className="mt-1">{playingWindowException.note} This exception opens result entry early but does not move the fixture or extend its final deadline.</p>
                    </div>
                  ) : null}
                  {fixtureDeadlineException ? (
                    <div className="rounded-xl border border-indigo-300 bg-indigo-50 px-3 py-2 text-sm text-indigo-950">
                      <p className="font-semibold">Exceptional deadline granted until {new Date(`${fixtureDeadlineException.extended_until}T12:00:00`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}.</p>
                      <p className="mt-1">{fixtureDeadlineException.reason} The Super User approved extra playing time for this fixture only.</p>
                    </div>
                  ) : null}
                  {finalSubmissionDeadline ? (
                    <div className="space-y-1 rounded-xl border border-sky-200 bg-white px-3 py-2 text-sm text-slate-800">
                      {finalPlayingCutoff && finalPlayingCutoff < finalSubmissionDeadline ? <p>Finish playing by <strong>{fixtureCutoffLabel(finalPlayingCutoff)} UK time</strong>.</p> : null}
                      <p>{fixtureDeadlineException ? "Submit the result by " : "Submit the result or a permitted reschedule request by "}<strong>{fixtureCutoffLabel(finalSubmissionDeadline)} UK time</strong>.</p>
                      <p>If the fixture remains unresolved after the deadline, the organiser can void it with no points. Until then, you can still record an already-played result; this does not extend the playing or reschedule window.</p>
                    </div>
                  ) : null}
                  {canGrantPlayingException ? (
                    <details id="playing-exception" open={playingExceptionOpen} onToggle={(event) => setPlayingExceptionOpen(event.currentTarget.open)} className="scroll-mt-24 rounded-xl border border-indigo-300 bg-white px-4 py-3 text-sm text-slate-800">
                      <summary className="cursor-pointer font-bold text-indigo-950">{fixtureDeadlineException ? "Extend playing exception" : "Grant playing exception"}</summary>
                      <p className="mt-2">Allow this fixture to be played beyond its four-week window. Agree a new final date with both players. This does not move the fixture or let players request weeks outside the standard window.</p>
                      <PlayingExceptionForm key={match.id} matchId={match.id} onSaved={setFixtureDeadlineException} />
                    </details>
                  ) : null}
                  {deadlineCase?.status === "pending_evidence" && finalSubmissionDeadline && finalSubmissionDeadline < new Date() ? (
                    <p className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-950">
                      This fixture has reached its final deadline and may need an organiser decision. If you’ve already played it and the fixture is still open, submit the result now.
                    </p>
                  ) : null}
                </section>
              ) : null}
              {!admin.loading &&
              viewerCanEditThisMatch &&
              competition?.competition_format === "league" &&
              match?.scheduled_for &&
              !isByeMatch &&
              !isArchived ? (
                <section id="reschedule-fixture" className={`${cardClass} scroll-mt-4 space-y-3 border-amber-300 bg-amber-50/40`}>
                  <h3 className="text-xl font-semibold text-slate-900">Request a different fixture week</h3>
                  <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-3 text-sm text-slate-700">
                    <p className="font-medium text-slate-900">Exceptional circumstances?</p>
                    <p className="mt-1">
                      You may request one week early, one week later, or two weeks later for reasons such as holiday, illness or working away. The Super User approves the calendar change so both players can clearly see when the fixture has moved; the four-week playing window above remains available for result entry.
                    </p>
                    {pendingRescheduleWeek ? (
                      <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">
                        Reschedule requested for the week beginning {rescheduleWeekLabel(pendingRescheduleWeek)}. Waiting for Super User review.
                      </p>
                    ) : null}
                    {approvedRescheduleWeek ? (
                      <p className="mt-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-emerald-900">
                        Approved playing week: {rescheduleWeekLabel(approvedRescheduleWeek)}. A further request does not extend the original playing window.
                      </p>
                    ) : null}
                    {!pendingRescheduleWeek && latestRescheduleForMatch?.status === "rejected" ? (
                      <p className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-900">
                        Latest reschedule request was not approved.
                      </p>
                    ) : null}
                    {canRequestReschedule ? (
                      <div className="mt-3 space-y-3">
                        <label className="block">
                          <span className="font-medium text-slate-900">Reason</span>
                          <select value={rescheduleReason} onChange={(event) => setRescheduleReason(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2">
                            <option value="">Select an exceptional reason</option>
                            {RESCHEDULE_REASONS.map((reason) => <option key={reason} value={reason}>{reason}</option>)}
                          </select>
                        </label>
                        <label className="block">
                          <span className="font-medium text-slate-900">Brief explanation</span>
                          <textarea
                            value={rescheduleDetails}
                            onChange={(event) => setRescheduleDetails(event.target.value)}
                            rows={2}
                            maxLength={300}
                            placeholder="For example: Away from 12–19 October. No medical details are needed."
                            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
                          />
                        </label>
                        <div className="flex flex-wrap gap-2">
                          {rescheduleTargetDates.map((week) => <button key={week} type="button" disabled={requestingReschedule} onClick={() => openRescheduleConfirmation(week)} className={buttonSecondaryClass}>
                            Request week of {rescheduleWeekLabel(week)}
                          </button>)}
                        </div>
                      </div>
                    ) : null}
                    {!pendingRescheduleWeek && approvedRescheduleWeek && deadlinePolicy?.reschedule && !rescheduleTargetDates.length && !userPendingSubmission && !userApprovedSubmission ? (
                      <p className="mt-2 text-sm text-slate-600">No further reschedule is available within the original four-week window. Contact the organiser if you need an exception.</p>
                    ) : null}
                  </div>
                </section>
              ) : null}
              {canAdminManageMatch && submissions.length ? (
                <section className={`${cardClass} space-y-3`}>
                  <h3 className="text-xl font-semibold text-slate-900">Result submissions</h3>
                  {admin.isAdmin && !admin.isSuper && !canAdminReviewThisMatch ? (
                    <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                      This match is outside your location. Only the Super User can review these submissions.
                    </p>
                  ) : null}
                  {submissions.map((s) => (
                    <div key={s.id} className="rounded-lg border border-slate-200 p-3">
                      <p className="text-sm text-slate-700">
                        Score: {teams.team1Label} {s.team1_score} - {s.team2_score} {teams.team2Label}
                      </p>
                      {isSnooker && s.status === "pending" && frames.some((frame) => frame.winner_side !== 0 || frame.team1_points > 0 || frame.team2_points > 0) ? (
                        <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
                          <p className="text-sm font-semibold text-slate-900">Submitted frame detail</p>
                          <div className="mt-2 space-y-2">
                            {frames.map((frame) => {
                              const winnerLabel =
                                frame.winner_side === 1
                                  ? teams.team1Label
                                  : frame.winner_side === 2
                                    ? teams.team2Label
                                    : "No winner set";
                              return (
                                <div key={frame.frame_number} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <p className="font-medium text-slate-900">Frame {frame.frame_number}</p>
                                    <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs text-slate-700">
                                      {winnerLabel}
                                    </span>
                                  </div>
                                  <p className="mt-1 text-slate-700">
                                    {teams.team1Label} {frame.team1_points} - {frame.team2_points} {teams.team2Label}
                                  </p>
                                  {(frame.breaks_over_30_team1_values_text || frame.breaks_over_30_team2_values_text) ? (
                                    <p className="mt-1 text-xs text-slate-500">
                                      Breaks over 30: {teams.team1Label} {frame.breaks_over_30_team1_values_text || "—"} · {teams.team2Label} {frame.breaks_over_30_team2_values_text || "—"}
                                    </p>
                                  ) : null}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ) : null}
                      {isSnooker && s.status === "pending" && !frames.some((frame) => frame.winner_side !== 0 || frame.team1_points > 0 || frame.team2_points > 0) ? (
                        <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-950">
                          <p className="font-semibold">
                            Submitted winner: {s.team1_score > s.team2_score ? teams.team1Label : teams.team2Label}
                          </p>
                          <p className="mt-1 text-emerald-800">
                            This result was submitted as a final frame score. Approving it will create the detailed frame record and save the winner automatically.
                          </p>
                        </div>
                      ) : null}
                      {!isSnooker ? (
                        <>
                          <p className="text-xs text-slate-500">
                            Break &amp; Run: {teams.team1Label} {s.break_and_run_team1 ?? 0} · {teams.team2Label} {s.break_and_run_team2 ?? 0}
                          </p>
                          <p className="text-xs text-slate-500">
                            Run Out: {teams.team1Label} {s.run_out_against_break_team1 ?? 0} · {teams.team2Label} {s.run_out_against_break_team2 ?? 0}
                          </p>
                        </>
                      ) : null}
                      <p className="text-xs text-slate-500">Status: {s.status}</p>
                      {isSubmissionEscalated(s.submitted_at) ? (
                        <p className="text-xs font-medium text-amber-700">Escalated to Super User (72h)</p>
                      ) : null}
                      <div className="mt-2 flex gap-2">
                        {s.status === "pending" ? (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmModal({
                                  title: "Approve Submitted Result",
                                  description: "Are you sure you want to approve this result?",
                                  confirmLabel: "Approve",
                                  onConfirm: async () => {
                                    await applySubmission(s);
                                    setConfirmModal(null);
                                  },
                                })
                              }
                            className="rounded-lg bg-emerald-700 px-3 py-1.5 text-sm font-medium text-white"
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setRejectModal({
                                  submission: s,
                                  reason: REJECTION_REASONS[0],
                                  comment: "",
                                })
                              }
                            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
                            >
                              Reject
                            </button>
                          </>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </section>
              ) : null}
                </>
              ) : null}
            </>
          ) : null}
        </RequireAuth>
        {showExpectedPreview && expectedPreview ? (
          <div className="fixed inset-0 z-[95] flex items-center justify-center bg-slate-950/55 p-4">
            <div className="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white p-5 shadow-xl">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[0.2em] text-teal-700">Expected Result</p>
                  <h2 className="mt-1 text-xl font-semibold text-slate-900">Projected Elo impact before the match starts</h2>
                  <p className="mt-1 text-sm text-slate-600">
                    Based on current {isSnooker ? "snooker" : "pool"} ratings. Actual movement is applied only after the result is saved and approved.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setExpectedPreviewDismissed(true)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700"
                >
                  Close
                </button>
              </div>

              <div className="mt-4 grid gap-3 md:grid-cols-2">
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4">
                  <p className="text-sm font-semibold text-emerald-900">{expectedPreview.favoriteName}</p>
                  <p className="mt-1 text-sm text-emerald-800">
                    Expected result: {expectedPreview.favoriteExpectedPct}% win chance
                  </p>
                  <p className="mt-1 text-sm text-emerald-800">Current Elo: {expectedPreview.favoriteCurrentRating}</p>
                  {isSnooker ? (
                    <p className="mt-1 text-sm text-emerald-800">Current handicap: {expectedPreview.favoriteCurrentHandicap && expectedPreview.favoriteCurrentHandicap > 0 ? `+${expectedPreview.favoriteCurrentHandicap}` : expectedPreview.favoriteCurrentHandicap ?? 0}</p>
                  ) : null}
                  <div className="mt-3 rounded-lg border border-emerald-200 bg-white/80 p-3 text-sm text-slate-700">
                    <p>If {expectedPreview.favoriteName} wins: Elo {expectedPreview.favoriteWinDelta >= 0 ? "+" : ""}{expectedPreview.favoriteWinDelta}</p>
                    <p>If {expectedPreview.favoriteName} loses: Elo {expectedPreview.favoriteLossDelta >= 0 ? "+" : ""}{expectedPreview.favoriteLossDelta}</p>
                  </div>
                </div>

                <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4">
                  <p className="text-sm font-semibold text-amber-900">{expectedPreview.underdogName}</p>
                  <p className="mt-1 text-sm text-amber-800">
                    Expected result: {expectedPreview.underdogExpectedPct}% win chance
                  </p>
                  <p className="mt-1 text-sm text-amber-800">Current Elo: {expectedPreview.underdogCurrentRating}</p>
                  {isSnooker ? (
                    <p className="mt-1 text-sm text-amber-800">Current handicap: {expectedPreview.underdogCurrentHandicap && expectedPreview.underdogCurrentHandicap > 0 ? `+${expectedPreview.underdogCurrentHandicap}` : expectedPreview.underdogCurrentHandicap ?? 0}</p>
                  ) : null}
                  <div className="mt-3 rounded-lg border border-amber-200 bg-white/80 p-3 text-sm text-slate-700">
                    <p>If {expectedPreview.underdogName} wins: Elo {expectedPreview.underdogWinDelta >= 0 ? "+" : ""}{expectedPreview.underdogWinDelta}</p>
                    <p>If {expectedPreview.underdogName} loses: Elo {expectedPreview.underdogLossDelta >= 0 ? "+" : ""}{expectedPreview.underdogLossDelta}</p>
                  </div>
                </div>
              </div>

              <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
                Upsets move ratings more than expected wins. Doubles, walkovers, void outcomes, and BYE results are excluded from Elo movement.
              </div>
            </div>
          </div>
        ) : null}
        <ConfirmModal
          open={Boolean(confirmModal)}
          title={confirmModal?.title ?? ""}
          description={confirmModal?.description ?? ""}
          confirmLabel={confirmModal?.confirmLabel ?? "Confirm"}
          tone={confirmModal?.tone ?? "default"}
          onCancel={() => setConfirmModal(null)}
          onConfirm={() => confirmModal?.onConfirm()}
        />
        {rejectModal ? (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-4">
            <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-5 shadow-xl">
              <h2 className="text-lg font-semibold text-slate-900">Reject submission</h2>
              <p className="mt-1 text-sm text-slate-600">
                Choose a reason and optional note. The user will see this and can correct/resubmit.
              </p>
              <div className="mt-4 space-y-3">
                <label className="block text-sm text-slate-700">
                  Reason
                  <select
                    className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                    value={rejectModal.reason}
                    onChange={(e) => setRejectModal((prev) => (prev ? { ...prev, reason: e.target.value } : prev))}
                  >
                    {REJECTION_REASONS.map((reason) => (
                      <option key={reason} value={reason}>
                        {reason}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-sm text-slate-700">
                  Note (optional)
                  <textarea
                    className="mt-1 min-h-20 w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                    value={rejectModal.comment}
                    onChange={(e) => setRejectModal((prev) => (prev ? { ...prev, comment: e.target.value } : prev))}
                  />
                </label>
              </div>
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRejectModal(null)}
                  className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const payload = rejectModal;
                    if (!payload) return;
                    setRejectModal(null);
                    await rejectSubmission(payload.submission, payload.reason, payload.comment);
                  }}
                  className="rounded-xl border border-rose-300 bg-rose-50 px-3 py-2 text-sm font-medium text-rose-900"
                >
                  Reject submission
                </button>
              </div>
            </div>
          </div>
        ) : null}
        <InfoModal
          open={Boolean(infoModal)}
          title={infoModal?.title ?? ""}
          description={infoModal?.description ?? ""}
          closeLabel={returnToFixturesAfterInfo ? "Back to my fixtures" : "OK"}
          onClose={() => {
            setInfoModal(null);
            if (returnToFixturesAfterInfo) {
              setReturnToFixturesAfterInfo(false);
              router.push("/my-fixtures");
            } else if (redirectAfterInfo) {
              setRedirectAfterInfo(false);
              router.push("/");
            }
          }}
        />
      </div>
    </main>
  );
}
