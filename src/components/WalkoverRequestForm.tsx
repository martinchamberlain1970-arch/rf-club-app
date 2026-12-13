"use client";

import { useState } from "react";
import { supabase } from "@/lib/supabase";

export default function WalkoverRequestForm({ matchId, entrantToken }: { matchId: string; entrantToken?: string }) {
  const [kind, setKind] = useState<"concede" | "claim" | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");

  async function submit() {
    if (!kind || busy || sent) return;
    setError("");
    setBusy(true);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (!entrantToken) {
        const token = (await supabase?.auth.getSession())?.data.session?.access_token;
        if (!token) throw new Error("Sign in again to send this request.");
        headers.Authorization = `Bearer ${token}`;
      }
      const path = entrantToken ? `/api/public/entrant/${encodeURIComponent(entrantToken)}` : `/api/matches/${encodeURIComponent(matchId)}/walkover-request`;
      const response = await fetch(path, { method: "POST", headers, body: JSON.stringify({ matchId, action: "walkover_request", kind, note }) });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.requestId) throw new Error(body?.error || "The request could not be submitted.");
      setSent(true);
    } catch (error) { setError(error instanceof Error ? error.message : "The request could not be submitted."); }
    finally { setBusy(false); }
  }

  return <section className="space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-slate-900">
    <p className="font-bold">Can’t complete this fixture?</p>
    {sent ? <p role="status">Request submitted for Super User review. No result or points have been awarded.</p> : <>
      <p>Use this for a genuine concession or no-show. A missed deadline on its own is not a walkover.</p>
      <div className="flex flex-wrap gap-2">{([["concede", "Concede fixture"], ["claim", "Request a walkover"]] as const).map(([value, label]) => (
        <button key={value} type="button" aria-pressed={kind === value} disabled={busy} onClick={() => { setKind(value); setNote(""); setError(""); }} className={`rounded-lg border px-3 py-2 font-bold ${kind === value ? "border-amber-900 bg-amber-900 text-white" : "border-amber-300 bg-white"}`}>{label}</button>
      ))}</div>
      {kind ? <form onSubmit={(event) => { event.preventDefault(); void submit(); }} className="space-y-2">
        <label className="block font-semibold">{kind === "concede" ? "Why are you conceding?" : "When was the match arranged, and what happened?"}
          <textarea required minLength={10} maxLength={500} rows={3} value={note} disabled={busy} onChange={(event) => setNote(event.target.value)} className="mt-1 block w-full rounded-lg border border-amber-300 bg-white p-2 font-normal" />
        </label>
        <p>Only the organiser sees your note. Don’t include private details. This request does not award a score.</p>
        {error ? <p role="alert" className="font-semibold text-rose-800">{error}</p> : null}
        <button type="submit" disabled={busy} className="rounded-lg bg-amber-900 px-3 py-2 font-bold text-white disabled:opacity-60">{busy ? "Submitting…" : "Submit for review"}</button>
      </form> : null}
    </>}
  </section>;
}
