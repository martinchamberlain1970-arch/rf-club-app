export const notificationTabs = [
  { id: "all", label: "All" },
  { id: "results", label: "Results" },
  { id: "reschedules", label: "Reschedules" },
  { id: "fixtures", label: "Fixture deadlines" },
  { id: "other", label: "Other requests" },
] as const;

export type NotificationTab = (typeof notificationTabs)[number]["id"];

export function notificationCategory(key: string): Exclude<NotificationTab, "all"> {
  const prefix = key.split(":", 1)[0];
  if (prefix === "result" || prefix === "result-auto-approved") return "results";
  if (prefix === "reschedule") return "reschedules";
  if (prefix === "fixture-deadline" || prefix === "fixture-deadline-decision") return "fixtures";
  return "other";
}

export function notificationsInTab<T extends { key: string }>(items: T[], tab: NotificationTab): T[] {
  return tab === "all" ? items : items.filter((item) => notificationCategory(item.key) === tab);
}

export function addDismissedNotifications(dismissed: ReadonlySet<string>, items: { key: string }[]) {
  return new Set([...dismissed, ...items.map(({ key }) => key)]);
}
