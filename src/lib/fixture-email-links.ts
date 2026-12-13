// Use the Club app, not the Rack & Frame marketing site or a preview deployment.
const clubAppOrigin = "https://rf-club-app.vercel.app";

export const myFixturesUrl = `${clubAppOrigin}/my-fixtures`;
export const fixtureSignInUrl = `${clubAppOrigin}/auth/sign-in?next=${encodeURIComponent("/my-fixtures")}`;

export function fixtureEmailUrl(matchId: string, hasLinkedAccount: boolean, entryToken?: string | null) {
  if (!hasLinkedAccount && entryToken && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(entryToken)) {
    return `${clubAppOrigin}/entrant/${entryToken}#fixture-${encodeURIComponent(matchId)}`;
  }
  return `${clubAppOrigin}/matches/${encodeURIComponent(matchId)}`;
}
