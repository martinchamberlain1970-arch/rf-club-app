"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import RequireAuth from "@/components/RequireAuth";
import ScreenHeader from "@/components/ScreenHeader";
import useAdminStatus from "@/components/useAdminStatus";
import { supabase } from "@/lib/supabase";

type RequestRow = { id: string; match_id: string; winner_id: string; kind: "concede" | "claim"; note: string; created_at: string; playerName: string; winnerName: string; fixture: string; competition: string; score: string };

async function queueRequest(method: "GET" | "POST" | "PATCH", body?: object) {
  const token = (await supabase?.auth.getSession())?.data.session?.access_token;
  if (!token) throw new Error("Sign in again to open the walkover queue.");
  const response = await fetch("/api/admin/masters-walkover", { method, cache: "no-store", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || "The request could not be processed.");
  return data;
}

export default function WalkoverRequestsPage() {
  const admin = useAdminStatus();
  const [requests, setRequests] = useState<RequestRow[] | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setRequests((await queueRequest("GET")).requests); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Could not load the queue."); }
  }, []);
  useEffect(() => { if (admin.isSuper) void load(); }, [admin.isSuper, load]);

  async function decide(row: RequestRow, approve: boolean) {
    const prompt = approve ? `Award ${row.winnerName} a ${row.score} walkover? Both participants will be emailed where an address is held.` : "Decline this request? This leaves the fixture open and does not award any points.";
    if (busy || !window.confirm(prompt)) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await queueRequest(approve ? "POST" : "PATCH", { requestId: row.id, matchId: row.match_id, winnerId: row.winner_id });
      setMessage(approve ? `Walkover saved. ${result.emails?.accepted ?? 0} of 2 emails accepted by Resend.` : "Request declined. The fixture is still open.");
      await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : "The decision could not be saved."); }
    finally { setBusy(false); }
  }

  return <RequireAuth><main className="mx-auto max-w-4xl space-y-4 p-4">
    <ScreenHeader title="Walkovers awaiting review" eyebrow="Club management" subtitle="Review player concessions and walkover requests. No request awards a result automatically." />
    {message ? <p role="status" className="rounded-xl bg-sky-50 p-4 text-sky-950">{message}</p> : null}
    {admin.loading ? <p>Checking access…</p> : !admin.isSuper ? <p>Super User access required.</p> : requests === null ? (message ? <button onClick={() => void load()}>Try again</button> : <p>Loading requests…</p>) : !requests.length ? <p className="rounded-xl border bg-white p-4">No walkovers awaiting review.</p> : requests.map((row) => <article key={row.id} className="space-y-2 rounded-xl border border-slate-200 bg-white p-4">
      <p className="text-xs font-bold uppercase text-teal-800">{row.competition}</p>
      <h2 className="text-lg font-bold">{row.fixture}</h2>
      <p>{row.playerName} {row.kind === "concede" ? "conceded the fixture" : "requested a walkover"} · {new Date(row.created_at).toLocaleString("en-GB", { timeZone: "Europe/London" })}</p>
      <p className="whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-3">{row.note}</p>
      <div className="flex flex-wrap gap-2 text-sm font-bold">
        <button type="button" disabled={busy} onClick={() => void decide(row, true)} className="rounded-lg bg-teal-800 px-3 py-2 text-white disabled:opacity-60">Award {row.winnerName} {row.score}</button>
        <button type="button" disabled={busy} onClick={() => void decide(row, false)} className="rounded-lg border border-slate-300 px-3 py-2 disabled:opacity-60">Decline request</button>
        <Link href={`/matches/${row.match_id}`} className="rounded-lg border border-slate-300 px-3 py-2">Open fixture / grant exception</Link>
      </div>
    </article>)}
  </main></RequireAuth>;
}
