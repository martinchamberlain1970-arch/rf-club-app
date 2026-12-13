type ScoringMatch = { player1_id: string | null; player2_id: string | null; winner_player_id: string | null };
export type ScoringFrame = {
  winner_player_id: string | null;
  masters_walkover_award?: boolean | null;
  team1_points?: number | null;
  team2_points?: number | null;
};

export function leagueFixtureScoring(match: ScoringMatch, frames: ScoringFrame[], isSnooker: boolean) {
  const walkover = Boolean(match.winner_player_id && frames.some((frame) => frame.masters_walkover_award));
  const played = frames.filter((frame) => !frame.masters_walkover_award);
  const scored = (player: string | null, side: 1 | 2) => {
    const awarded = walkover && match.winner_player_id === player ? (isSnooker ? 1 : 3) : 0;
    const framesWon = played.filter((frame) => player && frame.winner_player_id === player).length
      || (!frames.length && player && match.winner_player_id === player ? 1 : 0);
    const leaguePoints = framesWon + (isSnooker ? 0 : awarded);
    const tieBreak = isSnooker ? played.reduce((sum, frame) => sum + Number((side === 1 ? frame.team1_points : frame.team2_points) ?? 0), 0) : leaguePoints;
    return { leaguePoints, tieBreak, score: walkover ? awarded : isSnooker ? tieBreak : framesWon };
  };
  return { walkover, one: scored(match.player1_id, 1), two: scored(match.player2_id, 2) };
}
