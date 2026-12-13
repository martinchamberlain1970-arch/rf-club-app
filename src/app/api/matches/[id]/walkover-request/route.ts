import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { submitWalkoverRequest } from "@/lib/masters-walkover-requests";

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!url || !key || !token) return NextResponse.json({ error: "Sign in again to make a request." }, { status: 401 });
  const client = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
  const { data: { user } } = await client.auth.getUser(token);
  if (!user) return NextResponse.json({ error: "Sign in again to make a request." }, { status: 401 });
  const viewer = await client.from("app_users").select("linked_player_id").eq("id", user.id).maybeSingle();
  if (viewer.error || !viewer.data?.linked_player_id) return NextResponse.json({ error: "Your sign-in is not linked to a player profile." }, { status: 403 });
  const { id } = await context.params;
  return submitWalkoverRequest(client, viewer.data.linked_player_id, id, await request.json().catch(() => ({})) ?? {});
}
