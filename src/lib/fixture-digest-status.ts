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
export function fixtureDigestEmail({ savedContacts, signupContacts, linkedEmail, sunday }: {
  savedContacts: (string | null | undefined)[];
  signupContacts: (string | null | undefined)[];
  linkedEmail?: string | null;
  sunday: boolean;
}): string | null {
  const firstEmail = (emails: (string | null | undefined)[]) => emails.map((email) => email?.trim()).find(Boolean);
  // An explicitly saved fixture address takes priority over the sign-in account.
  return firstEmail(savedContacts) || (sunday
    ? linkedEmail?.trim() || firstEmail(signupContacts)
    : firstEmail(signupContacts) || linkedEmail?.trim()) || null;
}
