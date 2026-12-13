const DAY = 86_400_000;
const londonDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" });
const isoDate = (time: number) => new Date(time).toISOString().slice(0, 10);

export function outstandingFixtureWeekBounds(now: Date) {
  const parts = londonDate.formatToParts(now);
  const datePart = (type: "year" | "month" | "day") => Number(parts.find((part) => part.type === type)?.value);
  const localDate = new Date(Date.UTC(datePart("year"), datePart("month") - 1, datePart("day")));
  const monday = localDate.getTime() - ((localDate.getUTCDay() + 6) % 7) * DAY;
  return { current: isoDate(monday), next: isoDate(monday + 7 * DAY), afterNext: isoDate(monday + 14 * DAY) };
}

export function outstandingFixtureWeekBucket(
  scheduledFor: string,
  approvedPlayingWeek: string | null | undefined,
  bounds: ReturnType<typeof outstandingFixtureWeekBounds>,
) {
  const playingDate = (approvedPlayingWeek || scheduledFor).slice(0, 10);
  if (playingDate < bounds.current) return "previous";
  if (playingDate < bounds.next) return "current";
  if (playingDate < bounds.afterNext) return "next";
  return "later";
}
