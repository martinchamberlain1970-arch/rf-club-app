import type { getLeagueFixturePlayingDates } from "@/lib/league-deadline";

export type FixturePlayingDatesData = NonNullable<ReturnType<typeof getLeagueFixturePlayingDates>>;
const formatDate = (date: string) => new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London", day: "numeric", month: "short",
}).format(new Date(`${date}T12:00:00Z`));
const formatDeadline = (date: string) => new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London", weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
}).format(new Date(date));

export default function FixturePlayingDates({ dates }: { dates: FixturePlayingDatesData }) {
  return (
    <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-800">
      <p className="font-semibold">Four-week playing window</p>
      <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1 text-xs sm:grid-cols-4">
        {dates.weeks.map((week) => <div key={week.label}>
          <dt className="text-slate-600">{week.label}</dt>
          <dd className="font-semibold">{formatDate(week.from)} – {formatDate(week.to)}</dd>
        </div>)}
      </dl>
      {dates.playClosesAt && dates.playClosesAt !== dates.closesAt ? <p className="mt-2">Finish playing by: <strong>{formatDeadline(dates.playClosesAt)} UK time</strong></p> : null}
      <p className="mt-1">Submit result or reschedule request by: <strong>{formatDeadline(dates.closesAt)} UK time</strong></p>
    </div>
  );
}
