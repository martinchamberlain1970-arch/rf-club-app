import type { SupabaseClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";

export async function submitWalkoverRequest(client: SupabaseClient, playerId: string, matchId: string, body: { kind?: unknown; note?: unknown }) {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(matchId)) return NextResponse.json({ error: "Choose a valid fixture." }, { status: 400 });
  const note = typeof body.note === "string" ? body.note.trim() : "";
  if ((body.kind !== "concede" && body.kind !== "claim") || note.length < 10 || note.length > 500) {
    return NextResponse.json({ error: "Choose the request type and explain what happened in 10–500 characters." }, { status: 400 });
  }
  const { data, error } = await client.rpc("submit_masters_walkover_request", { p_match_id: matchId, p_player_id: playerId, p_kind: body.kind, p_note: note });
  if (error) return NextResponse.json({ error: error.code === "23505" ? "You already have a request waiting for review for this fixture." : error.code === "P0001" ? error.message : "Your request could not be saved." }, { status: 409 });
  return NextResponse.json({ requestId: data }, { status: 201 });
}
