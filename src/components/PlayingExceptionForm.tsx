"use client";

import { useState } from "react";
import { parsePlayingExceptionDate } from "@/lib/playing-exception-date";
import { supabase } from "@/lib/supabase";

const ukCutoff = (value: string) => new Date(value).toLocaleString("en-GB", { timeZone: "Europe/London", dateStyle: "long", timeStyle: "short" });

export default function PlayingExceptionForm({ matchId, onSaved, onCancel }: {
  matchId: string;
  onSaved: (value: { extended_until: string; reason: string }) => void;
  onCancel?: () => void;
}) {
  const [date, setDate] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(null);

  async function submit(preview: boolean) {
    if (busy) return;
    const extendedUntil = parsePlayingExceptionDate(date);
    if (!extendedUntil) { setFeedback({ text: "Enter a valid final playing date, for example 20/12/2026.", error: true }); return; }
    if (reason.trim().length < 5) { setFeedback({ text: "Enter a brief reason of at least 5 characters.", error: true }); return; }
    setBusy(true);
    setFeedback(null);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const token = (await supabase?.auth.getSession())?.data.session?.access_token;
      if (!token) throw new Error("Sign in again before managing a playing exception.");
      const response = await fetch("/api/admin/fixture-deadline-exceptions", {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ matchId, extendedUntil, reason: reason.trim(), preview }),
        signal: controller.signal,
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.ok) throw new Error(result?.error || "The playing exception could not be checked. Please try again.");
      if (preview) {
        setFeedback({ text: `Nothing saved. Finish playing by ${ukCutoff(result.playingCutoff)}; submit the result by ${ukCutoff(result.effectiveDeadline)} (UK time).`, error: false });
      } else {
        setFeedback({ text: "Playing exception saved. The revised cut-offs are shown on the fixture.", error: false });
        onSaved({ extended_until: extendedUntil, reason: reason.trim() });
        setDate("");
        setReason("");
      }
    } catch (error) {
      const text = controller.signal.aborted
        ? "The request timed out. Refresh the fixture to check whether it saved before trying again."
        : error instanceof Error ? error.message : "The playing exception could not be saved.";
      setFeedback({ text, error: true });
    } finally { clearTimeout(timer); setBusy(false); }
  }

  return <form noValidate className="mt-3 grid gap-3" onSubmit={(event) => { event.preventDefault(); void submit(false); }}>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="grid gap-1 text-sm font-semibold">New final playing date<input autoComplete="off" placeholder="DD/MM/YYYY" value={date} onChange={(event) => { setDate(event.target.value); setFeedback(null); }} className="rounded-lg border border-indigo-300 bg-white px-3 py-2" /></label>
      <label className="grid gap-1 text-sm font-semibold">Reason visible to players<input maxLength={300} placeholder="Brief reason; no private details" value={reason} onChange={(event) => { setReason(event.target.value); setFeedback(null); }} className="rounded-lg border border-indigo-300 bg-white px-3 py-2" /></label>
    </div>
    {feedback ? <p role={feedback.error ? "alert" : "status"} className={`rounded-lg border px-3 py-2 text-sm font-semibold ${feedback.error ? "border-rose-300 bg-rose-50 text-rose-950" : "border-emerald-200 bg-emerald-50 text-emerald-950"}`}>{feedback.text}</p> : null}
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={busy} onClick={() => void submit(true)} className="rounded-lg border border-indigo-300 bg-white px-4 py-2 text-sm font-bold text-indigo-950 disabled:opacity-50">Check new deadline</button>
      <button type="submit" disabled={busy} className="rounded-lg bg-indigo-800 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">{busy ? "Working…" : "Save playing exception"}</button>
      {onCancel ? <button type="button" disabled={busy} onClick={onCancel} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-800">Cancel</button> : null}
    </div>
  </form>;
}
