export type SundayFixtureStatus = "expired" | "due_today" | "exception" | "reschedule" | "play" | "review";

export function sundayRescheduleWeeks(weeks: string[], originalWeek: string) {
  // Availability in the app is not a reason to advertise early play by email.
  return weeks.filter((week) => week >= originalWeek.slice(0, 10));
}

export function sundayFixtureStatus(input: {
  now: Date;
  today: string;
  originalWeek: string;
  approvedWeek: string | null;
  normalDeadline: Date;
  finalDeadline: Date;
  finalDate: string;
  pendingResult: boolean;
  pendingReschedule: boolean;
  rescheduleWeeks: string[];
}): SundayFixtureStatus | null {
  if (input.originalWeek > input.today && (!input.approvedWeek || input.approvedWeek > input.today)) return null;
  if (input.pendingResult || input.pendingReschedule) return "review";
  if (input.now >= input.finalDeadline) return "expired";
  if (input.today === input.finalDate) return "due_today";
  if (input.now >= input.normalDeadline) return "exception";
  return input.rescheduleWeeks.length ? "reschedule" : "play";
}
