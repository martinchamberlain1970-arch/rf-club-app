export type SundayFixtureStatus = "expired" | "due_today" | "exception" | "reschedule" | "play" | "review";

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
