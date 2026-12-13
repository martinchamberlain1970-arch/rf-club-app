const londonDay = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London", weekday: "short", year: "numeric", month: "2-digit", day: "2-digit",
});

export function isSundayLastChance(now: Date, finalDeadline: Date) {
  if (now >= finalDeadline) return false;
  const currentDay = londonDay.format(now);
  return currentDay.startsWith("Sun") && currentDay === londonDay.format(finalDeadline);
}
