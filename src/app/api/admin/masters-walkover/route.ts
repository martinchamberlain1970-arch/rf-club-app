import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { sendMastersWalkoverEmails } from "@/lib/masters-walkover-email";

export const maxDuration = 60;

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const superEmail = (process.env.SUPER_ADMIN_EMAIL ?? process.env.NEXT_PUBLIC_SUPER_ADMIN_EMAIL ?? "").trim().toLowerCase();
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest) {
  if (!url || !serviceKey || !superEmail) return NextResponse.json({ error: "Walkovers are not configured." }, { status: 503 });
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return NextResponse.json({ error: "Sign in to award a walkover." }, { status: 401 });
  const client = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const { data: { user } } = await client.auth.getUser(token);
  if (!user || user.email?.toLowerCase() !== superEmail) return NextResponse.json({ error: "Only the Super User can award a Masters walkover." }, { status: 403 });
  const body = await request.json().catch(() => null);
  const matchId = String(body?.matchId ?? "");
  const winnerId = String(body?.winnerId ?? "");
  if (!uuid.test(matchId) || !uuid.test(winnerId)) return NextResponse.json({ error: "Choose the fixture and the player receiving the walkover." }, { status: 400 });
  const { data, error } = await client.rpc("award_masters_walkover", { p_match_id: matchId, p_winner_id: winnerId, p_actor_id: user.id });
  if (error) return NextResponse.json({ error: error.code === "P0001" ? error.message : "The walkover could not be recorded." }, { status: 409 });
  const emails = await sendMastersWalkoverEmails(client, { matchId, winnerId, awarded: Number(data), actorId: user.id, actorEmail: superEmail })
    .catch((error) => {
      console.error("Masters walkover email preparation failed", { matchId, error });
      return { accepted: 0, noEmail: 0, failed: 2 };
    });
  return NextResponse.json({ awarded: data, emails });
}
