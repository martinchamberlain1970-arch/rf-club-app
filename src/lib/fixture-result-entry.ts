type ResultEntryState = "open" | "overdue" | "too_early" | "closed";

export function fixtureResultEntryState({ status, archived, oneDay, window, earlyPlayException, now }: {
  status?: string | null;
  archived?: boolean;
  oneDay: boolean;
  window: { opensAt: Date; dueAt: Date } | null;
  earlyPlayException: boolean;
  now: Date;
}): ResultEntryState {
  if (archived || (status !== "pending" && status !== "in_progress")) return "closed";
  if (!window) return "open";
  if (now > window.dueAt) return oneDay ? "closed" : "overdue";
  if (!earlyPlayException && now < window.opensAt) return "too_early";
  return "open";
}
