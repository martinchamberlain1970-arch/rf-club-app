import { isLegionMastersLeague } from "@/lib/legion-masters";

const LONDON_TIME_ZONE = "Europe/London";
const TRANSITION_GRACE_WEEK_END = "2026-11-22";
const MASTERS_SUNDAY_PLAY_CUTOFF_FROM = "2026-12-13";

type ApprovedRescheduleAnchor = {
  match_id: string;
  original_scheduled_for: string | null;
  created_at?: string | null;
};

type FixtureDeadlineException = {
  match_id: string;
  extended_until: string | null;
  is_active?: boolean | null;
};

/** Keep deadlines tied to the first approved reschedule's original fixture week. */
export function buildLeagueFixtureAnchorMap(rows: ApprovedRescheduleAnchor[]) {
  const anchors = new Map<string, { date: string; createdAt: string }>();
  for (const row of rows) {
    if (!row.match_id || !row.original_scheduled_for) continue;
    const createdAt = row.created_at ?? "";
    const current = anchors.get(row.match_id);
    if (!current || createdAt < current.createdAt) {
      anchors.set(row.match_id, { date: row.original_scheduled_for, createdAt });
    }
  }
  return new Map([...anchors].map(([matchId, value]) => [matchId, value.date]));
}

export function buildLeagueFixtureDeadlineExceptionMap(rows: FixtureDeadlineException[]) {
  return new Map(
    rows
      .filter((row) => row.match_id && row.extended_until && row.is_active !== false)
      .map((row) => [row.match_id, row.extended_until as string])
  );
}

function londonOffsetMs(at: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: LONDON_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const value = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return Date.UTC(value("year"), value("month") - 1, value("day"), value("hour"), value("minute"), value("second")) - at.getTime();
}

/** App submission deadline, not the time play must finish at the club. */
export function getLeagueFixtureDeadlineTime(competitionName: string | null | undefined) {
  return isLegionMastersLeague(competitionName) ? "22:30" : "21:00";
}

function dateDaysAfter(scheduledFor: string | null | undefined, days: number) {
  if (!scheduledFor) return null;
  const [year, month, day] = scheduledFor.slice(0, 10).split("-").map(Number);
  if (!year || !month || !day) return null;
  return new Date(Date.UTC(year, month - 1, day + days, 12)).toISOString().slice(0, 10);
}

export function getLeagueFixtureDeadline(scheduledFor: string | null | undefined, competitionName?: string | null) {
  return getLeagueFixtureDeadlineOnDate(dateDaysAfter(scheduledFor, 6), competitionName);
}

function londonTimeOnDate(dateValue: string | null | undefined, time: string) {
  if (!dateValue) return null;
  const [year, month, day] = dateValue.slice(0, 10).split("-").map(Number);
  if (!year || !month || !day) return null;
  const [hour, minute] = time.split(":").map(Number);
  const wallClockGuess = new Date(Date.UTC(year, month - 1, day, hour, minute, 0));
  return new Date(wallClockGuess.getTime() - londonOffsetMs(wallClockGuess));
}

export function getLeagueFixtureDeadlineOnDate(dateValue: string | null | undefined, competitionName?: string | null) {
  return londonTimeOnDate(dateValue, getLeagueFixtureDeadlineTime(competitionName));
}

/** Where the club closes early, players still have until the later app deadline to submit. */
export function getLeagueFixturePlayingCutoff(submissionDeadline: Date, competitionName?: string | null) {
  if (!isLegionMastersLeague(competitionName)) return submissionDeadline;
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: LONDON_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short" }).formatToParts(submissionDeadline);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((value) => value.type === type)?.value;
  const date = `${part("year")}-${part("month")}-${part("day")}`;
  return part("weekday") === "Sun" && date >= MASTERS_SUNDAY_PLAY_CUTOFF_FROM
    ? londonTimeOnDate(date, "18:00") ?? submissionDeadline
    : submissionDeadline;
}

function getTransitionGraceDeadline(competitionName?: string | null) {
  const [year, month, day] = TRANSITION_GRACE_WEEK_END.split("-").map(Number);
  const [hour, minute] = getLeagueFixtureDeadlineTime(competitionName).split(":").map(Number);
  const wallClockGuess = new Date(Date.UTC(year, month - 1, day, hour, minute, 0));
  return new Date(wallClockGuess.getTime() - londonOffsetMs(wallClockGuess));
}

export function hasLeagueFixtureTransitionGrace(scheduledFor: string | null | undefined, competitionName?: string | null) {
  if (!isLegionMastersLeague(competitionName)) return false;
  const originalDeadline = getLeagueFixtureDeadline(scheduledFor, competitionName);
  if (!originalDeadline) return false;
  const standardFinalDeadline = new Date(originalDeadline.getTime() + 14 * 24 * 60 * 60 * 1000);
  return standardFinalDeadline < getTransitionGraceDeadline(competitionName);
}

/** The normal four-week playing window closes two Sundays after the fixture's due week. */
export function getLeagueFixtureFinalDeadline(scheduledFor: string | null | undefined, competitionName?: string | null) {
  const originalDeadline = getLeagueFixtureDeadline(scheduledFor, competitionName);
  if (!originalDeadline) return null;
  const finalDate = dateDaysAfter(scheduledFor, 20);
  const standardFinalDeadline = isLegionMastersLeague(competitionName) && finalDate && finalDate >= MASTERS_SUNDAY_PLAY_CUTOFF_FROM
    ? getLeagueFixtureDeadlineOnDate(finalDate, competitionName)!
    : new Date(originalDeadline.getTime() + 14 * 24 * 60 * 60 * 1000);

  // The five fixtures still overdue when the original-date rule was restored
  // receive one final week from 16 November. Normal enforcement resumes on
  // Monday 23 November 2026; fixtures naturally due on 22 November are not extended.
  if (!isLegionMastersLeague(competitionName)) return standardFinalDeadline;
  const graceDeadline = getTransitionGraceDeadline(competitionName);
  return standardFinalDeadline > graceDeadline ? standardFinalDeadline : graceDeadline;
}

export function getLeagueFixtureEffectiveFinalDeadline(
  scheduledFor: string | null | undefined,
  competitionName?: string | null,
  exceptionUntil?: string | null
) {
  const normalDeadline = getLeagueFixtureFinalDeadline(scheduledFor, competitionName);
  const exceptionDeadline = getLeagueFixtureDeadlineOnDate(exceptionUntil, competitionName);
  if (!normalDeadline) return exceptionDeadline;
  if (!exceptionDeadline) return normalDeadline;
  return exceptionDeadline > normalDeadline ? exceptionDeadline : normalDeadline;
}

/** Admin-only move; the ordinary player reschedule rules don't use exceptions. */
export function canMoveFixtureWithPlayingException(originalWeek: string, targetWeek: string, competitionName: string, exceptionDate: string | null | undefined, now: Date) {
  const offsetDays = (Date.parse(`${targetWeek}T00:00:00Z`) - Date.parse(`${originalWeek}T00:00:00Z`)) / 86_400_000;
  if ([-7, 7, 14].includes(offsetDays)) return true;
  const deadline = getLeagueFixtureDeadlineOnDate(exceptionDate, competitionName);
  return Boolean(offsetDays > 14 && exceptionDate && targetWeek <= exceptionDate && deadline && getLeagueFixturePlayingCutoff(deadline, competitionName) > now);
}

/** A follow-up move can use a later week still inside the original four-week window. */
export function getAvailableFixtureRescheduleWeeks(
  originalWeek: string | null | undefined,
  approvedWeek: string | null | undefined,
  competitionName: string | null | undefined,
  now: Date,
) {
  if (!originalWeek) return [];
  const original = originalWeek.slice(0, 10);
  const approved = approvedWeek?.slice(0, 10);
  const finalDeadline = getLeagueFixtureFinalDeadline(original, competitionName);
  if (!finalDeadline || finalDeadline <= now) return [];
  // An initial request changes the original week. After a move, the original week
  // can be a later choice if the fixture had previously moved a week earlier.
  return (approved ? [-7, 0, 7, 14] : [-7, 7, 14]).flatMap((offset) => {
    const week = dateDaysAfter(original, offset);
    const end = getLeagueFixtureDeadline(week, competitionName);
    return week && (!approved || week > approved) && end && getLeagueFixturePlayingCutoff(end, competitionName) > now && end <= finalDeadline ? [week] : [];
  });
}

export function getLeagueFixturePlayingDates(originalWeek: string | null | undefined, competitionName?: string | null, exceptionUntil?: string | null) {
  if (!originalWeek || !/^\d{4}-\d{2}-\d{2}/.test(originalWeek)) return null;
  const closesAt = getLeagueFixtureEffectiveFinalDeadline(originalWeek, competitionName, exceptionUntil);
  if (!closesAt) return null;
  const [year, month, day] = originalWeek.slice(0, 10).split("-").map(Number);
  const dateAt = (offset: number) => new Date(Date.UTC(year, month - 1, day + offset, 12)).toISOString().slice(0, 10);
  const weeks = ["Week before", "Original due week", "One week after", "Two weeks after"].map((label, index) => {
    const start = (index - 1) * 7;
    return { label, from: dateAt(start), to: dateAt(start + 6) };
  });
  return { weeks, closesAt: closesAt.toISOString(), playClosesAt: getLeagueFixturePlayingCutoff(closesAt, competitionName).toISOString() };
}

/** Legacy claim-window helper retained for existing recorded deadline cases. */
export function getLeagueFixtureClaimWindowOpens(scheduledFor: string | null | undefined, competitionName?: string | null) {
  const finalDeadline = getLeagueFixtureFinalDeadline(scheduledFor, competitionName);
  return finalDeadline ? new Date(finalDeadline.getTime() - 7 * 24 * 60 * 60 * 1000) : null;
}

/** Legacy-named helper: unresolved fixtures are eligible for voiding after the submission deadline. */
export function getLeagueFixtureWalkoverReviewUntil(scheduledFor: string | null | undefined, competitionName?: string | null, exceptionUntil?: string | null) {
  return getLeagueFixtureEffectiveFinalDeadline(scheduledFor, competitionName, exceptionUntil);
}
