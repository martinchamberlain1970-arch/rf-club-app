"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import RequireAuth from "@/components/RequireAuth";
import PageNav from "@/components/PageNav";
import { supabase } from "@/lib/supabase";
import { getLeagueFixtureDeadline } from "@/lib/league-deadline";
import { assignFixtureBookings, fixtureBookingLabel, type FixtureBooking } from "@/lib/fixture-bookings";
import { isLegionMastersLeague } from "@/lib/legion-masters";
import { formatMatchHandicapStart } from "@/lib/match-handicap";
import { getCalendarCurrentLeagueWeek } from "@/lib/league-current-week";
import LeaguePlayerSummaryModal from "@/components/LeaguePlayerSummaryModal";
import FixturePlayingDates, { type FixturePlayingDatesData } from "@/components/FixturePlayingDates";

type WeekFilter = "last" | "this" | "next";
type FixtureView = "weekly" | "all" | "results" | "weekly-results" | "tables";

type MatchRow = {
  id: string;
  competition_id: string;
  player1_id: string | null;
  player2_id: string | null;
  team1_player1_id: string | null;
  team1_player2_id: string | null;
  team2_player1_id: string | null;
  team2_player2_id: string | null;
  status: "pending" | "in_progress" | "complete" | "bye";
  scheduled_for: string | null;
  round_no: number | null;
  match_no: number | null;
  opening_break_player_id: string | null;
  winner_player_id: string | null;
  best_of: number;
  team1_handicap_start: number | null;
  team2_handicap_start: number | null;
};

type CompetitionRow = {
  id: string;
  name: string;
  sport_type: "snooker" | "pool_8_ball" | "pool_9_ball";
  competition_format: "knockout" | "league";
  handicap_enabled: boolean;
  is_archived: boolean;
  is_completed: boolean;
};

type PlayerRow = {
  id: string;
  display_name: string;
  full_name: string | null;
};

type FrameRow = { match_id: string; winner_player_id: string | null };
type LeagueTableRow = { playerId: string; playerName: string; played: number; won: number; lost: number; voided: number; points: number; pointsFor: number; pointsAgainst: number; pointsDifference: number };
type LeagueFixture = { id: string; sourceMatchId: string; week: number; originalWeek: number; matchNo: number; bestOf: number; status: string; scheduledFor: string | null; player1Id: string | null; player2Id: string | null; player1: string; player2: string; openingBreaker: string | null; team1HandicapStart: number; team2HandicapStart: number; score: { player1: number; player2: number; void: boolean } | null; isReschedulePlaceholder: boolean; rescheduledFrom: string | null; rescheduledTo: string | null; voidedByWithdrawal?: boolean; walkover?: boolean; playingDates?: FixturePlayingDatesData | null };
type LeagueData = { competition: CompetitionRow; fixtures: LeagueFixture[]; withdrawalResults?: LeagueFixture[]; table: LeagueTableRow[]; updatedAt: string };

function startOfWeek(date: Date) {
  const d = new Date(date);
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  d.setHours(0, 0, 0, 0);
  return d;
}

function addDays(date: Date, days: number) {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

function isoDate(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

const competitionFilterKey = (name: string | undefined) => (name ?? "Competition").trim().replace(/\s+/g, " ").toLocaleLowerCase("en-GB");
const fixtureTimingLabel = (scheduledFor: string | null, isLeague: boolean, complete: boolean, competitionName?: string) => {
  if (!scheduledFor) return "";
  if (isLeague) {
    const start = new Date(`${scheduledFor.slice(0, 10)}T13:00:00`);
    const deadline = getLeagueFixtureDeadline(scheduledFor, competitionName);
    if (deadline) return ` · Window ${start.toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} – ${deadline.toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" })}`;
  }
  return ` · ${complete ? "Played" : "Plays by"} ${new Date(`${scheduledFor.slice(0, 10)}T21:00:00`).toLocaleString("en-GB", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })}`;
};

export default function MyFixturesPage() {
  const [linkedPlayerId, setLinkedPlayerId] = useState<string | null>(null);
  const [matches, setMatches] = useState<MatchRow[]>([]);
  const [competitions, setCompetitions] = useState<CompetitionRow[]>([]);
  const [players, setPlayers] = useState<PlayerRow[]>([]);
  const [frames, setFrames] = useState<FrameRow[]>([]);
  const [fixtureBookings, setFixtureBookings] = useState<FixtureBooking[]>([]);
  const [leagueData, setLeagueData] = useState<Record<string, LeagueData>>({});
  const [filter, setFilter] = useState<WeekFilter>("this");
  const [view, setView] = useState<FixtureView>("weekly");
  const [selectedLeagueId, setSelectedLeagueId] = useState("");
  const [selectedResultsWeek, setSelectedResultsWeek] = useState("current");
  const [fixtureCompetitionFilter, setFixtureCompetitionFilter] = useState("all");
  const [opponentFilter, setOpponentFilter] = useState("all");
  const [leaguePlayerId, setLeaguePlayerId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const cardClass = "rounded-2xl border border-slate-200 bg-white p-4 shadow-sm";

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("view") !== "all") return;
    const timer = window.setTimeout(() => setView("all"), 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    const run = async () => {
      const client = supabase;
      if (!client) return;
      const authRes = await client.auth.getUser();
      const userId = authRes.data.user?.id ?? null;
      if (!userId) return;
      const linkRes = await client.from("app_users").select("linked_player_id").eq("id", userId).maybeSingle();
      const playerId = linkRes.data?.linked_player_id ?? null;
      setLinkedPlayerId(playerId);
      if (!playerId) return;

      const matchesRes = await client
        .from("matches")
        .select("id,competition_id,player1_id,player2_id,team1_player1_id,team1_player2_id,team2_player1_id,team2_player2_id,status,scheduled_for,round_no,match_no,opening_break_player_id,winner_player_id,best_of,team1_handicap_start,team2_handicap_start")
        .eq("is_archived", false)
        .or(
          `player1_id.eq.${playerId},player2_id.eq.${playerId},team1_player1_id.eq.${playerId},team1_player2_id.eq.${playerId},team2_player1_id.eq.${playerId},team2_player2_id.eq.${playerId}`
        )
        .order("scheduled_for", { ascending: true })
        .order("round_no", { ascending: true })
        .order("match_no", { ascending: true });

      if (matchesRes.error) {
        setMessage(matchesRes.error.message);
        return;
      }

      const loadedMatches = ((matchesRes.data ?? []) as unknown) as MatchRow[];
      setMatches(loadedMatches);
      const competitionIds = [...new Set(loadedMatches.map((match) => match.competition_id).filter(Boolean))];
      const playerIds = [...new Set(
        loadedMatches.flatMap((match) =>
          [
            match.player1_id,
            match.player2_id,
            match.team1_player1_id,
            match.team1_player2_id,
            match.team2_player1_id,
            match.team2_player2_id,
          ].filter(Boolean) as string[]
        )
      )];

      const [competitionRes, playerRes, framesRes, bookingsRes] = await Promise.all([
        competitionIds.length
          ? client.from("competitions").select("id,name,sport_type,competition_format,handicap_enabled,is_archived,is_completed").in("id", competitionIds)
          : Promise.resolve({ data: [], error: null }),
        playerIds.length
          ? client.from("players").select("id,display_name,full_name").in("id", playerIds)
          : Promise.resolve({ data: [], error: null }),
        loadedMatches.length
          ? client.from("frames").select("match_id,winner_player_id").in("match_id", loadedMatches.map((match) => match.id))
          : Promise.resolve({ data: [], error: null }),
        competitionIds.length
          ? client
              .from("table_reservations")
              .select("id,competition_id,participant_one_player_id,participant_two_player_id,starts_at,ends_at,purpose,status")
              .in("competition_id", competitionIds)
              .eq("purpose", "fixture")
              .eq("status", "booked")
              .or(`participant_one_player_id.eq.${playerId},participant_two_player_id.eq.${playerId}`)
          : Promise.resolve({ data: [], error: null }),
      ]);
      if (competitionRes.error || playerRes.error || framesRes.error) {
        setMessage(competitionRes.error?.message || playerRes.error?.message || framesRes.error?.message || "Failed to load fixtures.");
        return;
      }
      const loadedCompetitions = ((competitionRes.data ?? []) as unknown) as CompetitionRow[];
      setCompetitions(loadedCompetitions);
      setPlayers(((playerRes.data ?? []) as unknown) as PlayerRow[]);
      setFrames(((framesRes.data ?? []) as unknown) as FrameRow[]);
      setFixtureBookings(bookingsRes.error ? [] : (((bookingsRes.data ?? []) as unknown) as FixtureBooking[]));
      const leagueResponses = await Promise.all(loadedCompetitions.filter((competition) =>
        competition.competition_format === "league" &&
        !competition.is_archived &&
        !competition.is_completed &&
        isLegionMastersLeague(competition.name)
      ).map(async (competition) => {
        const response = await fetch(`/api/public/leagues/${encodeURIComponent(competition.id)}`, { cache: "no-store" });
        if (!response.ok) return null;
        return [competition.id, await response.json() as LeagueData] as const;
      }));
      setLeagueData(Object.fromEntries(leagueResponses.filter((entry): entry is readonly [string, LeagueData] => Boolean(entry))));
    };
    void run();
  }, []);

  const competitionById = useMemo(() => new Map(competitions.map((competition) => [competition.id, competition])), [competitions]);
  const playerNameById = useMemo(
    () => new Map(players.map((player) => [player.id, player.full_name?.trim() ? player.full_name : player.display_name])),
    [players]
  );

  const range = useMemo(() => {
    const thisWeekStart = startOfWeek(new Date());
    const currentStart =
      filter === "last" ? addDays(thisWeekStart, -7) : filter === "next" ? addDays(thisWeekStart, 7) : thisWeekStart;
    const currentEnd = addDays(currentStart, 6);
    return {
      from: isoDate(currentStart),
      to: isoDate(currentEnd),
      label: `${currentStart.toLocaleDateString("en-GB", { day: "numeric", month: "long" })} - ${currentEnd.toLocaleDateString("en-GB", { day: "numeric", month: "long" })}`,
    };
  }, [filter]);

  const allFixtureRows = useMemo(() => {
    const framesByMatch = new Map<string, FrameRow[]>();
    for (const frame of frames) framesByMatch.set(frame.match_id, [...(framesByMatch.get(frame.match_id) ?? []), frame]);
    const publishedFixtureByMatch = new Map<string, LeagueFixture>();
    for (const league of Object.values(leagueData)) {
      for (const fixture of league.fixtures) {
        if (!fixture.isReschedulePlaceholder) publishedFixtureByMatch.set(fixture.sourceMatchId ?? fixture.id, fixture);
      }
    }
    const bookingByMatch = assignFixtureBookings(matches, fixtureBookings);
    return matches.flatMap((match) => {
        const isDoubles = Boolean(match.team1_player1_id || match.team2_player1_id);
        const isBye = match.status === "bye" || Boolean(match.player1_id && match.player1_id === match.player2_id);
        const onTeamOne = isDoubles
          ? [match.team1_player1_id, match.team1_player2_id].includes(linkedPlayerId)
          : match.player1_id === linkedPlayerId;
        const myIds = isDoubles
          ? onTeamOne ? [match.team1_player1_id, match.team1_player2_id] : [match.team2_player1_id, match.team2_player2_id]
          : onTeamOne ? [match.player1_id] : [match.player2_id];
        const opponentIds = isDoubles
          ? onTeamOne ? [match.team2_player1_id, match.team2_player2_id] : [match.team1_player1_id, match.team1_player2_id]
          : isBye ? [] : onTeamOne ? [match.player2_id] : [match.player1_id];
        const teamOneIds = (isDoubles ? [match.team1_player1_id, match.team1_player2_id] : [match.player1_id]).filter(Boolean);
        const teamTwoIds = (isDoubles ? [match.team2_player1_id, match.team2_player2_id] : [match.player2_id]).filter(Boolean);
        const matchFrames = framesByMatch.get(match.id) ?? [];
        let teamOneScore = matchFrames.filter((frame) => frame.winner_player_id && teamOneIds.includes(frame.winner_player_id)).length;
        let teamTwoScore = matchFrames.filter((frame) => frame.winner_player_id && teamTwoIds.includes(frame.winner_player_id)).length;
        if (!matchFrames.length && match.winner_player_id) {
          teamOneScore = teamOneIds.includes(match.winner_player_id) ? 1 : 0;
          teamTwoScore = teamTwoIds.includes(match.winner_player_id) ? 1 : 0;
        }
        const publishedFixture = publishedFixtureByMatch.get(match.id);
        const competition = competitionById.get(match.competition_id);
        const teamOneLabel = teamOneIds.map((id) => playerNameById.get(id as string) ?? "TBC").join(" & ");
        const teamTwoLabel = teamTwoIds.map((id) => playerNameById.get(id as string) ?? "TBC").join(" & ");
        const activeRow = {
          match,
          competition,
          myLabel: myIds.filter(Boolean).map((id) => playerNameById.get(id as string) ?? "TBC").join(" & "),
          opponentLabel: opponentIds.filter(Boolean).map((id) => playerNameById.get(id as string) ?? "TBC").join(" & ") || "BYE",
          opponentIds: opponentIds.filter(Boolean) as string[],
          scoreLabel: !isBye && match.status === "complete" ? (!match.winner_player_id ? "VOID" : onTeamOne ? `${teamOneScore} – ${teamTwoScore}` : `${teamTwoScore} – ${teamOneScore}`) : null,
          displayScheduledFor: publishedFixture?.rescheduledTo ?? match.scheduled_for,
          displayWeek: publishedFixture?.week ?? match.round_no ?? 1,
          playingDates: publishedFixture?.playingDates ?? null,
          isBye,
          isReschedulePlaceholder: false,
          rescheduledFrom: publishedFixture?.rescheduledFrom ?? null,
          rescheduledTo: publishedFixture?.rescheduledTo ?? null,
          booking: bookingByMatch.get(match.id) ?? null,
          handicapLabel: !isBye && competition?.sport_type === "snooker" && competition.handicap_enabled
            ? formatMatchHandicapStart(teamOneLabel, teamTwoLabel, match.team1_handicap_start, match.team2_handicap_start)
            : null,
        };
        if (!activeRow.rescheduledFrom || !activeRow.rescheduledTo) return [activeRow];
        return [
          activeRow,
          {
            ...activeRow,
            displayScheduledFor: activeRow.rescheduledFrom,
            displayWeek: publishedFixture?.originalWeek ?? match.round_no ?? 1,
            isReschedulePlaceholder: true,
            playingDates: null,
            scoreLabel: null,
            booking: null,
          },
        ];
      }).sort((a, b) => String(a.displayScheduledFor ?? "").localeCompare(String(b.displayScheduledFor ?? "")) || a.displayWeek - b.displayWeek);
  }, [competitionById, fixtureBookings, frames, leagueData, linkedPlayerId, matches, playerNameById]);

  const fixtureRows = useMemo(() => allFixtureRows.filter(({ displayScheduledFor }) => displayScheduledFor && displayScheduledFor >= range.from && displayScheduledFor <= range.to), [allFixtureRows, range]);
  const attentionRows = useMemo(() => {
    const now = new Date();
    return allFixtureRows.filter(({ match, competition, displayScheduledFor, isBye, isReschedulePlaceholder, rescheduledFrom }) => {
      if (isReschedulePlaceholder || isBye || !["pending", "in_progress"].includes(match.status) || !displayScheduledFor) return false;
      const deadline = getLeagueFixtureDeadline(rescheduledFrom ?? displayScheduledFor, competition?.name);
      return Boolean(rescheduledFrom || (deadline && deadline < now));
    });
  }, [allFixtureRows]);
  const weeklyFixtureRows = useMemo(() => {
    const highlightedMatchIds = new Set(attentionRows.map(({ match }) => match.id));
    return fixtureRows.filter(({ match }) => !highlightedMatchIds.has(match.id));
  }, [attentionRows, fixtureRows]);
  const resultRows = useMemo(() => allFixtureRows.filter(({ match, isReschedulePlaceholder }) => match.status === "complete" && !isReschedulePlaceholder), [allFixtureRows]);
  const filterSourceRows = view === "results" ? resultRows : allFixtureRows;
  const fixtureCompetitionOptions = useMemo(() => {
    const options = new Map<string, string>();
    for (const { competition } of filterSourceRows) {
      if (competition) options.set(competitionFilterKey(competition.name), competition.name.trim().replace(/\s+/g, " "));
    }
    return [...options].map(([key, name]) => ({ key, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [filterSourceRows]);
  const opponentOptions = useMemo(() => {
    const rows = fixtureCompetitionFilter === "all" ? filterSourceRows : filterSourceRows.filter(({ competition }) => competitionFilterKey(competition?.name) === fixtureCompetitionFilter);
    return [...new Set(rows.flatMap((row) => row.opponentIds))].map((id) => ({ id, name: playerNameById.get(id) ?? "Player" })).sort((a, b) => a.name.localeCompare(b.name));
  }, [filterSourceRows, fixtureCompetitionFilter, playerNameById]);
  const filteredFixtureRows = useMemo(() => filterSourceRows.filter(({ competition, opponentIds }) => (fixtureCompetitionFilter === "all" || competitionFilterKey(competition?.name) === fixtureCompetitionFilter) && (opponentFilter === "all" || opponentIds.includes(opponentFilter))), [filterSourceRows, fixtureCompetitionFilter, opponentFilter]);
  const leagueCompetitions = useMemo(() => competitions.filter((competition) =>
    competition.competition_format === "league" &&
    !competition.is_archived &&
    !competition.is_completed &&
    isLegionMastersLeague(competition.name) &&
    leagueData[competition.id]
  ), [competitions, leagueData]);
  const activeLeagueId = leagueCompetitions.some((competition) => competition.id === selectedLeagueId) ? selectedLeagueId : leagueCompetitions[0]?.id || "";
  const activeLeague = activeLeagueId ? leagueData[activeLeagueId] : null;
  const activeLeagueWeeks = useMemo(() => [...new Set([...(activeLeague?.fixtures ?? []), ...(activeLeague?.withdrawalResults ?? [])].map((fixture) => fixture.week))].sort((a, b) => a - b), [activeLeague]);
  const activeLeagueCurrentWeek = useMemo(() => getCalendarCurrentLeagueWeek(activeLeague?.fixtures ?? [], activeLeagueWeeks), [activeLeague, activeLeagueWeeks]);
  const visibleCompetitionWeek = selectedResultsWeek === "current" ? activeLeagueCurrentWeek : Number(selectedResultsWeek);
  const competitionWeekFixtures = useMemo(() => [...(activeLeague?.fixtures ?? []), ...(activeLeague?.withdrawalResults ?? [])].filter((fixture) => fixture.week === visibleCompetitionWeek && fixture.status !== "bye").sort((a, b) => a.matchNo - b.matchNo), [activeLeague, visibleCompetitionWeek]);
  const playableCompetitionWeekFixtures = useMemo(() => competitionWeekFixtures.filter((fixture) => !fixture.isReschedulePlaceholder && !fixture.voidedByWithdrawal), [competitionWeekFixtures]);
  const competitionWeekResults = useMemo(() => playableCompetitionWeekFixtures.filter((fixture) => fixture.status === "complete" && fixture.score), [playableCompetitionWeekFixtures]);

  const renderFixtureCards = (rows: typeof allFixtureRows, emptyMessage: string) => rows.length ? (
    <section className="space-y-3">
      {rows.map(({ match, competition, myLabel, opponentLabel, scoreLabel, displayScheduledFor, displayWeek, playingDates, isBye, isReschedulePlaceholder, rescheduledFrom, rescheduledTo, booking, handicapLabel }) => {
        const canOfferReschedule = Boolean(
          !isReschedulePlaceholder &&
          !isBye &&
          competition?.competition_format === "league" &&
          (match.status === "pending" || match.status === "in_progress") &&
          match.scheduled_for &&
          match.player1_id &&
          match.player2_id
        );
        const canOfferBooking = Boolean(
          !isReschedulePlaceholder &&
          !isBye &&
          competition &&
          (match.status === "pending" || match.status === "in_progress") &&
          match.player1_id &&
          match.player2_id &&
          match.player1_id !== match.player2_id &&
          !booking
        );
        const hasBookingShortcut = canOfferBooking || Boolean(booking);
        const actionGridClass = canOfferReschedule && hasBookingShortcut ? "sm:grid-cols-3" : canOfferReschedule || hasBookingShortcut ? "sm:grid-cols-2" : "sm:grid-cols-1";
        const card = (
          <div className={`block rounded-2xl border p-4 shadow-sm ${isReschedulePlaceholder ? "border-amber-300 bg-amber-50" : "border-slate-200 bg-white"}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-semibold text-slate-900">{competition?.name ?? "Competition fixture"}</p>
            <span className={`rounded-full border px-2 py-0.5 text-xs ${isReschedulePlaceholder ? "border-amber-300 bg-amber-100 text-amber-900" : match.status === "complete" ? "border-blue-200 bg-blue-50 text-blue-800" : match.status === "in_progress" ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-slate-300 bg-slate-50 text-slate-700"}`}>
              {isReschedulePlaceholder ? "Rescheduled" : isBye ? "BYE" : match.status === "complete" ? "Result" : match.status === "in_progress" ? "Live" : rescheduledFrom ? "Rescheduled fixture" : "Scheduled"}
            </span>
          </div>
          <div className="mt-2 grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-center text-sm text-slate-800"><span>{myLabel}</span><strong className="min-w-14 rounded-lg bg-slate-900 px-2 py-1.5 text-white">{isBye ? "—" : scoreLabel ?? "v"}</strong><span>{opponentLabel}</span></div>
          <p className="mt-2 text-xs text-slate-500">
            {competition?.competition_format === "league" ? `Week ${displayWeek}` : `Round ${match.round_no ?? 1} · Match ${match.match_no ?? 1}`}
            {isLegionMastersLeague(competition?.name) && displayScheduledFor
              ? ` · ${isReschedulePlaceholder || !rescheduledFrom ? "Week beginning" : "Rescheduled week beginning"} ${new Date(`${displayScheduledFor.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "Europe/London" })}`
              : fixtureTimingLabel(displayScheduledFor, competition?.competition_format === "league", match.status === "complete", competition?.name)}
          </p>
          {playingDates ? <FixturePlayingDates dates={playingDates} /> : null}
          {isReschedulePlaceholder ? <p className="mt-2 text-sm font-semibold text-amber-900">Rescheduled to {rescheduledTo ? new Date(`${rescheduledTo}T12:00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }) : "the new fixture week"}. Enter the result against the fixture in its new week.</p> : null}
          {!isReschedulePlaceholder && rescheduledFrom ? <p className="mt-2 text-xs font-semibold text-teal-800">Rescheduled from {new Date(`${rescheduledFrom}T12:00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}</p> : null}
          {!isBye && match.opening_break_player_id ? <p className="mt-2 text-xs font-semibold text-emerald-700">Opening break: {playerNameById.get(match.opening_break_player_id) ?? "Assigned player"}</p> : null}
          {handicapLabel ? <p className="mt-2 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-sm font-bold text-sky-950">{handicapLabel}</p> : null}
          {booking ? <p className="mt-2 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-sm font-semibold text-sky-950">Table booked: {fixtureBookingLabel(booking)}</p> : null}
        </div>
        );
        return isReschedulePlaceholder
          ? <div key={`${match.id}:original`}>{card}</div>
          : <div key={`${match.id}:active`} className="space-y-2">
              {card}
              {!isBye ? <div className={`grid gap-2 ${actionGridClass}`}>
                <Link href={`/matches/${match.id}`} className="rounded-xl border border-teal-700 bg-teal-700 px-3 py-2 text-center text-sm font-bold text-white shadow-sm">
                  {match.status === "complete" ? "View result" : "Open fixture"}
                </Link>
                {canOfferBooking ? (
                  <Link href={`/table-bookings?competitionId=${encodeURIComponent(competition!.id)}&player1Id=${encodeURIComponent(match.player1_id!)}&player2Id=${encodeURIComponent(match.player2_id!)}#request-table`} className="rounded-xl border border-sky-400 bg-sky-50 px-3 py-2 text-center text-sm font-bold text-sky-950 shadow-sm">
                    Book a table
                  </Link>
                ) : booking ? (
                  <Link href="/table-bookings#confirmed-bookings" className="rounded-xl border border-sky-400 bg-sky-50 px-3 py-2 text-center text-sm font-bold text-sky-950 shadow-sm">
                    View table booking
                  </Link>
                ) : null}
                {canOfferReschedule ? (
                  <Link href={`/matches/${match.id}#reschedule-fixture`} className="rounded-xl border border-amber-400 bg-amber-100 px-3 py-2 text-center text-sm font-bold text-amber-950 shadow-sm">
                    Request reschedule
                  </Link>
                ) : null}
              </div> : null}
            </div>;
      })}
    </section>
  ) : <section className="rounded-2xl border border-slate-200 bg-white p-4 text-slate-600 shadow-sm">{emptyMessage}</section>;

  return (
    <main className="min-h-screen bg-slate-100 p-3 sm:p-6 landscape:p-2">
      <div className="mx-auto max-w-5xl space-y-4">
        <RequireAuth>
          <section className="rounded-2xl border border-slate-200 bg-gradient-to-r from-teal-50 via-slate-50 to-amber-50 p-4 shadow-sm">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-teal-700">Player</p>
                <h1 className="text-2xl font-bold text-slate-900 sm:text-3xl">My Fixtures</h1>
                <p className="mt-1 text-sm text-slate-600">Your fixtures, competition-wide weekly results and league tables.</p>
              </div>
              <PageNav />
            </div>
          </section>

          <section className={cardClass}>
            <div><p className="text-xs font-semibold uppercase tracking-wide text-teal-700">My competition centre</p><h2 className="mt-1 text-xl font-bold text-slate-950">Fixtures, results and tables</h2></div>
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
              {([
                ["weekly", "Weekly view", "Last, this and next week"],
                ["all", "All fixtures", `${matches.length} total`],
                ["results", "My results", `${resultRows.length} completed`],
                ["weekly-results", "Weekly fixtures & results", "Everyone's matches"],
                ["tables", "League tables", `${leagueCompetitions.length} league${leagueCompetitions.length === 1 ? "" : "s"}`],
              ] as Array<[FixtureView, string, string]>).map(([value, label, detail]) => <button key={value} type="button" onClick={() => { setView(value); if (value === "all" || value === "results") { setFixtureCompetitionFilter("all"); setOpponentFilter("all"); } }} className={`rounded-xl border p-3 text-left transition ${view === value ? "border-teal-700 bg-teal-700 text-white shadow-sm" : "border-slate-200 bg-slate-50 text-slate-800 hover:bg-white"}`}><span className="block text-sm font-bold">{label}</span><span className={`mt-1 block text-xs ${view === value ? "text-teal-50" : "text-slate-500"}`}>{detail}</span></button>)}
            </div>
            <div className="mt-3 rounded-xl border border-amber-300 bg-amber-50 px-3 py-3 text-sm text-amber-950">
              <p className="font-bold">Need to play in a different week?</p>
              <p className="mt-1">Open <strong>All fixtures</strong> and select <strong>Request a different week</strong> beneath any eligible fixture. You can ask for one week earlier, one week later, or two weeks later.</p>
            </div>
          </section>

          {view === "weekly" ? <section className={cardClass}>
            <p className="text-sm font-semibold text-slate-900">Fixture Window</p>
            <p className="mt-1 text-sm text-slate-600">Switch between last week, this week, and next week to focus on the current playing window.</p>
            <div className="mt-3 grid gap-2 sm:grid-cols-3">
              {([
                ["last", "Last Week"],
                ["this", "This Week"],
                ["next", "Next Week"],
              ] as Array<[WeekFilter, string]>).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setFilter(value)}
                  className={`rounded-2xl border px-4 py-3 text-left text-sm transition ${
                    filter === value
                      ? "border-teal-700 bg-teal-700 text-white shadow-sm"
                      : "border-slate-300 bg-slate-50 text-slate-700 hover:bg-white"
                  }`}
                >
                  <span className="block font-semibold">{label}</span>
                  <span className={`mt-1 block text-xs ${filter === value ? "text-teal-50" : "text-slate-500"}`}>
                    {value === "last" ? "Review last week's results and deadlines." : value === "this" ? "Check the current live playing week." : "See the next upcoming fixtures."}
                  </span>
                </button>
              ))}
            </div>
            <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">
              Showing fixtures for <span className="font-semibold text-slate-900">{range.label}</span>
            </div>
          </section> : null}

          {message ? <section className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-rose-900 shadow-sm">{message}</section> : null}

          {linkedPlayerId && (view === "all" || view === "results") ? <section className={cardClass}><div className="flex flex-wrap items-end justify-between gap-3"><div><p className="text-sm font-semibold text-slate-900">Filter {view === "results" ? "results" : "fixtures"}</p><p className="mt-1 text-xs text-slate-500">Narrow the list by competition, opponent, or both.</p></div><span className="rounded-full bg-teal-50 px-3 py-1 text-xs font-bold text-teal-800">{filteredFixtureRows.length} shown</span></div><div className="mt-3 grid gap-3 sm:grid-cols-2"><label className="text-sm font-medium text-slate-700">Competition<select value={fixtureCompetitionFilter} onChange={(event) => { setFixtureCompetitionFilter(event.target.value); setOpponentFilter("all"); }} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2"><option value="all">All competitions</option>{fixtureCompetitionOptions.map((competition) => <option key={competition.key} value={competition.key}>{competition.name}</option>)}</select></label><label className="text-sm font-medium text-slate-700">Opponent<select value={opponentFilter} onChange={(event) => setOpponentFilter(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2"><option value="all">All opponents</option>{opponentOptions.map((opponent) => <option key={opponent.id} value={opponent.id}>{opponent.name}</option>)}</select></label></div></section> : null}

          {!linkedPlayerId ? (
            <section className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-amber-900 shadow-sm">
              No linked player profile found for this account yet.
            </section>
          ) : view === "weekly" ? <>
              {attentionRows.length ? <section className="rounded-2xl border border-amber-300 bg-amber-50 p-4 shadow-sm">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-xs font-bold uppercase tracking-wide text-amber-800">Still to be played</p>
                    <h2 className="mt-1 text-xl font-bold text-amber-950">Outstanding &amp; rescheduled fixtures</h2>
                    <p className="mt-1 text-sm text-amber-900">These matches remain on your dashboard until they are completed or formally closed. Rescheduled matches show their approved new playing week.</p>
                  </div>
                  <span className="rounded-full bg-amber-200 px-3 py-1 text-sm font-black text-amber-950">{attentionRows.length}</span>
                </div>
                <div className="mt-4">{renderFixtureCards(attentionRows, "")}</div>
              </section> : null}
              {renderFixtureCards(
                weeklyFixtureRows,
                fixtureRows.length
                  ? "Any fixture needing attention this week is shown once in the highlighted section above."
                  : "No fixtures found for this week selection."
              )}
            </>
            : view === "all" ? renderFixtureCards(filteredFixtureRows, fixtureCompetitionFilter !== "all" || opponentFilter !== "all" ? "No fixtures match those filters." : "No fixtures have been published for you yet.")
              : view === "results" ? renderFixtureCards(filteredFixtureRows, fixtureCompetitionFilter !== "all" || opponentFilter !== "all" ? "No results match those filters." : "You do not have any completed results yet.")
                : view === "weekly-results" ? <section className={cardClass}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div><p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">All players</p><h2 className="mt-1 text-xl font-bold text-slate-950">Weekly fixtures &amp; results</h2><p className="mt-1 text-sm text-slate-600">Choose a competition and week to see completed results and fixtures still to be played.</p></div>
                    {activeLeague ? <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-bold text-emerald-800">{competitionWeekResults.length} of {playableCompetitionWeekFixtures.length} completed</span> : null}
                  </div>
                  {activeLeague ? <>
                    <div className="mt-4 grid gap-3 sm:grid-cols-2">
                      <label className="text-sm font-medium text-slate-700">Competition<select value={activeLeagueId} onChange={(event) => { setSelectedLeagueId(event.target.value); setSelectedResultsWeek("current"); }} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2">{leagueCompetitions.map((competition) => <option key={competition.id} value={competition.id}>{competition.name}</option>)}</select></label>
                      <label className="text-sm font-medium text-slate-700">Week<select value={selectedResultsWeek} onChange={(event) => setSelectedResultsWeek(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2"><option value="current">Current (Week {activeLeagueCurrentWeek})</option>{activeLeagueWeeks.map((week) => <option key={week} value={week}>Week {week}</option>)}</select></label>
                    </div>
                    <div className="mt-4 space-y-3">
                      {competitionWeekFixtures.map((fixture) => <article key={fixture.id} className={`rounded-2xl border p-4 ${fixture.isReschedulePlaceholder ? "border-amber-300 bg-amber-50" : "border-slate-200 bg-slate-50"}`}>
                        <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs font-bold uppercase tracking-wide text-slate-500">Week {fixture.week} · Match {fixture.matchNo}</p><div className="flex items-center gap-2">{fixture.scheduledFor ? <p className="text-xs text-slate-500">{new Date(`${fixture.scheduledFor.slice(0, 10)}T12:00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}</p> : null}<span className={`rounded-full border px-2 py-0.5 text-xs font-bold ${fixture.isReschedulePlaceholder ? "border-amber-300 bg-amber-100 text-amber-900" : fixture.status === "complete" ? "border-blue-200 bg-blue-50 text-blue-800" : fixture.status === "in_progress" ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-amber-200 bg-amber-50 text-amber-800"}`}>{fixture.isReschedulePlaceholder ? "Rescheduled" : fixture.status === "complete" ? "Result" : fixture.status === "in_progress" ? "Live" : "To play"}</span></div></div>
                        <div className="mt-3 grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-center text-sm text-slate-800"><span className="font-semibold">{fixture.player1}</span><strong className={`min-w-16 rounded-lg px-2 py-1.5 ${fixture.score ? "bg-slate-900 text-white" : "border border-slate-300 bg-white text-slate-700"}`}>{fixture.score?.void && !fixture.voidedByWithdrawal ? "VOID" : fixture.score ? `${fixture.score.player1} – ${fixture.score.player2}` : "v"}</strong><span className="font-semibold">{fixture.player2}</span></div>
                        {fixture.walkover && fixture.score ? <p className="mt-2 text-center text-sm font-bold text-amber-900">Walkover</p> : null}
                        {fixture.voidedByWithdrawal ? <p className="mt-2 text-center text-sm font-bold text-amber-900">Void — player withdrew. Does not count towards the league table.</p> : null}
                        {fixture.playingDates ? <FixturePlayingDates dates={fixture.playingDates} /> : null}
                        {!fixture.isReschedulePlaceholder && activeLeague.competition.sport_type === "snooker" && activeLeague.competition.handicap_enabled ? <p className="mt-2 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-center text-sm font-bold text-sky-950">{formatMatchHandicapStart(fixture.player1, fixture.player2, fixture.team1HandicapStart, fixture.team2HandicapStart)}</p> : null}
                        {fixture.isReschedulePlaceholder ? <p className="mt-2 text-center text-sm font-semibold text-amber-900">Rescheduled to {fixture.rescheduledTo ? new Date(`${fixture.rescheduledTo}T12:00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }) : "the new fixture week"}.</p> : null}
                        {!fixture.isReschedulePlaceholder && fixture.rescheduledFrom ? <p className="mt-2 text-center text-xs font-semibold text-teal-800">Rescheduled from {new Date(`${fixture.rescheduledFrom}T12:00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}</p> : null}
                      </article>)}
                      {!competitionWeekFixtures.length ? <p className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">No fixtures are scheduled for Week {visibleCompetitionWeek}.</p> : null}
                    </div>
                  </> : <p className="mt-4 text-sm text-slate-600">You are not currently listed in a league competition.</p>}
                </section>
                : <section className={`${cardClass} landscape:p-3`}>
                  <div className="flex flex-wrap items-end justify-between gap-3"><div><p className="text-xs font-semibold uppercase tracking-wide text-amber-700">Live standings</p><h2 className="mt-1 text-xl font-bold text-slate-950">League table</h2></div>{leagueCompetitions.length > 1 ? <label className="text-sm font-medium text-slate-700">Competition<select value={activeLeagueId} onChange={(event) => setSelectedLeagueId(event.target.value)} className="ml-2 rounded-lg border border-slate-300 bg-white px-3 py-2">{leagueCompetitions.map((competition) => <option key={competition.id} value={competition.id}>{competition.name}</option>)}</select></label> : null}</div>
                  {activeLeague ? <>
                    <p className="mt-2 font-semibold text-slate-800">{activeLeague.competition.name}</p>
                    <p className="mt-2 rounded-xl border border-lime-300 bg-lime-50 px-3 py-2 text-sm text-emerald-950"><strong>Top 8 highlighted:</strong> current Legion Masters Cup qualification places.</p>
                    <div className="mt-4 overflow-x-auto">
                      <table className="w-full min-w-[820px] text-sm landscape:min-w-0 landscape:text-[11px] landscape:[&_td]:px-1 landscape:[&_th]:px-1">
                        <thead><tr className="border-b-2 border-slate-900 text-left"><th className="p-2">Pos</th><th className="p-2">Player</th><th className="p-2 text-center">P</th><th className="p-2 text-center">W</th><th className="p-2 text-center">L</th><th className="p-2 text-center">Void</th><th className="p-2 text-center">PF</th><th className="p-2 text-center">PA</th><th className="p-2 text-center">PD</th><th className="p-2 text-center">Pts</th><th className="p-2 text-center">Finals</th></tr></thead>
                        <tbody>{activeLeague.table.map((row, index) => {
                          const qualifying = index < 8;
                          return <tr key={row.playerId} className={`border-b ${qualifying ? "border-lime-300 bg-lime-50" : "border-slate-200"} ${qualifying && index === 7 ? "border-b-4 border-b-lime-500" : ""} ${row.playerId === linkedPlayerId ? "ring-2 ring-inset ring-emerald-500" : ""}`}><td className="p-2 font-black">{index + 1}{qualifying ? <span className="ml-1 text-lime-700">★</span> : null}</td><td className="p-2 font-semibold"><button type="button" onClick={() => setLeaguePlayerId(row.playerId)} className="text-left underline decoration-teal-300 decoration-2 underline-offset-4 hover:text-teal-800">{row.playerName}</button>{row.playerId === linkedPlayerId ? <span className="ml-2 text-xs font-bold text-emerald-800 landscape:ml-1 landscape:text-[10px]">YOU</span> : null}</td><td className="p-2 text-center">{row.played}</td><td className="p-2 text-center">{row.won}</td><td className="p-2 text-center">{row.lost}</td><td className="p-2 text-center">{row.voided}</td><td className="p-2 text-center">{row.pointsFor}</td><td className="p-2 text-center">{row.pointsAgainst}</td><td className="p-2 text-center font-bold">{row.pointsDifference > 0 ? "+" : ""}{row.pointsDifference}</td><td className="p-2 text-center text-lg font-black landscape:text-sm">{row.points}</td><td className="p-2 text-center">{qualifying ? <span className="whitespace-nowrap rounded-full bg-lime-200 px-2 py-0.5 text-xs font-semibold text-lime-950 landscape:text-[10px]">Cup place</span> : "—"}</td></tr>;
                        })}</tbody>
                      </table>
                    </div>
                    <div className="mt-4 flex flex-wrap items-center justify-between gap-3"><p className="text-xs text-slate-500">Updated {new Date(activeLeague.updatedAt).toLocaleString("en-GB")}</p><Link href={`/league/${activeLeagueId}`} className="rounded-lg border border-teal-300 px-3 py-2 text-sm font-bold text-teal-800">Open full league centre</Link></div>
                  </> : <p className="mt-4 text-sm text-slate-600">You are not currently listed in an active Legion Masters competition with a published table.</p>}
                  {activeLeague && leaguePlayerId ? <LeaguePlayerSummaryModal player={{ id: leaguePlayerId, name: activeLeague.table.find((row) => row.playerId === leaguePlayerId)?.playerName ?? "Player" }} competitionName={activeLeague.competition.name} fixtures={[...activeLeague.fixtures, ...(activeLeague.withdrawalResults ?? [])]} onClose={() => setLeaguePlayerId(null)} /> : null}
                </section>}
        </RequireAuth>
      </div>
    </main>
  );
}
