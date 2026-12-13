export type SundayFixtureStatus = "expired" | "due_today" | "exception" | "reschedule" | "play" | "review";

export type SundayRescheduleOption = { week: string; closesAt: Date; earlier: boolean };

export function sundayRescheduleInstructions(options: SundayRescheduleOption[], now: Date) {
  const timeZone = "Europe/London";
  const day = new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "numeric", day: "numeric" });
  const time = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "numeric", minute: "2-digit", hour12: true });
  const week = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short" });
  const weekLabel = (option: SundayRescheduleOption) => week.format(new Date(`${option.week}T12:00:00Z`));
  const earlyToday = options.find((option) => option.earlier && option.closesAt > now && day.format(option.closesAt) === day.format(now));
  const otherWeeks = options.filter((option) => option !== earlyToday && option.closesAt > now);
  const messages = [];
  if (earlyToday) {
    const cutOff = time.format(earlyToday.closesAt).replace(/\s+/g, "").toLowerCase();
    messages.push(`Play early today only — cut-off ${cutOff} UK time (week beginning ${weekLabel(earlyToday)}).`);
  }
  if (otherWeeks.length) messages.push(`Play and submit the result, or request one of the remaining weeks for an exceptional reason: ${otherWeeks.map(weekLabel).join(", ")}.`);
  if (messages.length) messages.push("Any reschedule must be approved before it is confirmed.");
  return messages.join(" ");
}

export function sundayFixtureStatus(input: {
  now: Date;
  today: string;
  opensOn: string;
  normalDeadline: Date;
  finalDeadline: Date;
  finalDate: string;
  pendingResult: boolean;
  pendingReschedule: boolean;
  approvedReschedule: boolean;
  rescheduleWeeks: string[];
}): SundayFixtureStatus | null {
  if (input.pendingResult || input.pendingReschedule) return "review";
  if (input.today < input.opensOn) return null;
  if (input.now >= input.finalDeadline) return "expired";
  if (input.today === input.finalDate) return "due_today";
  if (input.now >= input.normalDeadline) return "exception";
  return !input.approvedReschedule && input.rescheduleWeeks.length ? "reschedule" : "play";
}
