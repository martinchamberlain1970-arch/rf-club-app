export const externalKnockoutLeagues = {
  gravesham: "Gravesham Pool League",
  dartford: "Dartford & District Pool League",
} as const;

export const externalKnockoutFormats = {
  singles: "Singles",
  doubles: "Doubles",
  team: "Team",
} as const;

export function externalKnockoutDefaultMinutes(format: string) {
  if (format === "team") return 240;
  if (format === "doubles") return 120;
  return 60;
}

export function externalKnockoutDetails(league: unknown, format: unknown) {
  if (typeof league !== "string" || !Object.hasOwn(externalKnockoutLeagues, league)
    || typeof format !== "string" || !Object.hasOwn(externalKnockoutFormats, format)) return null;
  const leagueKey = league as keyof typeof externalKnockoutLeagues;
  const formatKey = format as keyof typeof externalKnockoutFormats;
  return {
    league: leagueKey,
    format: formatKey,
    marker: `external-knockout:${leagueKey}:${formatKey}`,
    title: `${externalKnockoutLeagues[leagueKey]} — ${externalKnockoutFormats[formatKey]} Knockout`,
  };
}

// Use the existing 'other' reservation workflow and a server-generated marker.
export function readExternalKnockout(reservation: { purpose: string; team_name?: string | null }) {
  if (reservation.purpose !== "other") return null;
  const [kind, league, format, extra] = (reservation.team_name ?? "").split(":");
  return kind === "external-knockout" && extra === undefined ? externalKnockoutDetails(league, format) : null;
}
