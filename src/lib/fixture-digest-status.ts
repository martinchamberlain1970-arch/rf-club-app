export function fixtureDigestStatus(input: {
  hasPendingResult: boolean;
  hasPendingReschedule: boolean;
  scheduledFor: string;
  weekStart: string;
  windowEnd: string;
  originalDeadline: Date;
  finalDeadline: Date;
  now: Date;
}) {
  if (input.hasPendingResult) return "result_review";
  if (input.hasPendingReschedule) return "reschedule_review";
  if (input.finalDeadline < input.now) return "deadline_passed";
  if (input.scheduledFor >= input.weekStart && input.scheduledFor < input.windowEnd) return "scheduled";
  if (input.originalDeadline < input.now || input.scheduledFor < input.weekStart) return "outstanding";
  return null;
}
