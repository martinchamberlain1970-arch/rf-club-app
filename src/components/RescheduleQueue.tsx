"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import RequireAuth from "@/components/RequireAuth";
import ScreenHeader from "@/components/ScreenHeader";
import useAdminStatus from "@/components/useAdminStatus";
import MessageModal from "@/components/MessageModal";
import { supabase } from "@/lib/supabase";
import { logAudit } from "@/lib/audit";
import { resultSubmittedRescheduleNote } from "@/lib/reschedule-result-guard";

type RescheduleRequest = {
  id: string;
  match_id: string;
  competition_id: string;
  requester_user_id: string;
  requester_player_id: string | null;
  original_scheduled_for: string;
  requested_scheduled_for: string;
  status: "pending" | "approved" | "rejected";
  reviewed_by_user_id: string | null;
  reviewed_at: string | null;
  note: string | null;
  created_at: string;
};

type MatchRow = {
  id: string;
  player1_id: string | null;
  player2_id: string | null;
  scheduled_for: string | null;
  status: "pending" | "in_progress" | "complete" | "bye";
};

type CompetitionRow = { id: string; name: string };
type PlayerRow = { id: string; display_name: string; full_name: string | null };
const requestTabs = [
  { key: "pending", label: "Pending", empty: "No reschedule requests are waiting for review." },
  { key: "approved", label: "Approved", empty: "No approved reschedule requests yet." },
  { key: "rejected", label: "Closed / rejected", empty: "No closed or rejected reschedule requests yet." },
] as const;
const requestsPerPage = 10;
const dateLabel = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", year: "numeric" });
const decisionDateLabel = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

function timingLabel(originalDate: string, requestedDate: string) {
  const original = new Date(`${originalDate}T12:00:00`);
  const requested = new Date(`${requestedDate}T12:00:00`);
  const days = Math.round((requested.getTime() - original.getTime()) / 86_400_000);
  if (days === -7) return "one week early";
  if (days === 7) return "one week later";
  if (days === 14) return "two weeks later";
  return `in the week beginning ${dateLabel(requestedDate)}`;
}

export default function RescheduleQueue({ embedded = false }: { embedded?: boolean }) {
  const admin = useAdminStatus();
  const [requests, setRequests] = useState<RescheduleRequest[]>([]);
  const [matches, setMatches] = useState<MatchRow[]>([]);
  const [competitions, setCompetitions] = useState<CompetitionRow[]>([]);
  const [players, setPlayers] = useState<PlayerRow[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<RescheduleRequest["status"]>("pending");
  const [competitionFilter, setCompetitionFilter] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);

  const load = async () => {
    const client = supabase;
    if (!client) return;
    const [requestRes, matchRes, competitionRes, playerRes] = await Promise.all([
      client.from("league_reschedule_requests").select("*").order("created_at", { ascending: false }),
      client.from("matches").select("id,player1_id,player2_id,scheduled_for,status"),
      client.from("competitions").select("id,name"),
      client.from("players").select("id,display_name,full_name"),
    ]);
    setLoading(false);
    if (requestRes.error || matchRes.error || competitionRes.error || playerRes.error) {
      setMessage(
        requestRes.error?.message ||
          matchRes.error?.message ||
          competitionRes.error?.message ||
          playerRes.error?.message ||
          "Failed to load reschedule requests."
      );
      return;
    }
    setRequests((requestRes.data ?? []) as RescheduleRequest[]);
    setMatches((matchRes.data ?? []) as MatchRow[]);
    setCompetitions((competitionRes.data ?? []) as CompetitionRow[]);
    setPlayers((playerRes.data ?? []) as PlayerRow[]);
  };

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams(window.location.search);
      const initial = requestTabs.find((tab) => tab.key === params.get("status"));
      if (initial) setStatus(initial.key);
      setSearch(params.get("q") ?? "");
      void load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  const playerNameById = useMemo(
    () => new Map(players.map((player) => [player.id, player.full_name?.trim() ? player.full_name : player.display_name])),
    [players]
  );
  const competitionNameById = useMemo(() => new Map(competitions.map((competition) => [competition.id, competition.name])), [competitions]);
  const matchById = useMemo(() => new Map(matches.map((match) => [match.id, match])), [matches]);
  const requestNames = (request: RescheduleRequest) => {
    const match = matchById.get(request.match_id);
    const playerOne = match?.player1_id ? playerNameById.get(match.player1_id) ?? "Unknown player" : "TBC";
    const playerTwo = match?.player2_id ? playerNameById.get(match.player2_id) ?? "Unknown player" : "TBC";
    const requester = request.requester_player_id ? playerNameById.get(request.requester_player_id) ?? "Unknown player" : "Super User";
    return { playerOne, playerTwo, requester };
  };
  const matchingRequests = requests.filter((request) => {
    if (competitionFilter && request.competition_id !== competitionFilter) return false;
    const names = requestNames(request);
    const query = search.trim().toLowerCase().split(/\s+/);
    const text = `${names.playerOne} ${names.playerTwo} ${names.requester}`.toLowerCase();
    return query.every((word) => text.includes(word));
  });
  const selectedRequests = matchingRequests.filter((request) => request.status === status).sort((a, b) =>
    (status === "pending" ? b.created_at.localeCompare(a.created_at) : (b.reviewed_at ?? b.created_at).localeCompare(a.reviewed_at ?? a.created_at)));
  const pageCount = Math.max(1, Math.ceil(selectedRequests.length / requestsPerPage));
  const currentPage = Math.min(page, pageCount - 1);
  const visibleRequests = selectedRequests.slice(currentPage * requestsPerPage, (currentPage + 1) * requestsPerPage);

  const reviewRequest = async (request: RescheduleRequest, nextStatus: "approved" | "rejected") => {
    const client = supabase;
    if (!client || !admin.isSuper || !admin.userId) return;
    setBusyId(request.id);
    if (nextStatus === "approved") {
      const existingSubmission = await client
        .from("result_submissions")
        .select("id,status")
        .eq("match_id", request.match_id)
        .in("status", ["pending", "approved"])
        .limit(1)
        .maybeSingle();
      if (existingSubmission.error) {
        setBusyId(null);
        setMessage(existingSubmission.error.message);
        return;
      }
      const currentMatch = matchById.get(request.match_id);
      if (existingSubmission.data || currentMatch?.status === "complete") {
        const reviewedAt = new Date().toISOString();
        const closeRequest = await client
          .from("league_reschedule_requests")
          .update({
            status: "rejected",
            reviewed_by_user_id: admin.userId,
            reviewed_at: reviewedAt,
            note: resultSubmittedRescheduleNote(request.note),
          })
          .eq("id", request.id)
          .eq("status", "pending");
        setBusyId(null);
        if (closeRequest.error) {
          setMessage(closeRequest.error.message);
          return;
        }
        await logAudit("league_reschedule_closed_result_submitted", {
          entityType: "match",
          entityId: request.match_id,
          summary: "Reschedule request closed because a result had already been submitted.",
          meta: {
            competitionId: request.competition_id,
            originalScheduledFor: request.original_scheduled_for,
            requestedScheduledFor: request.requested_scheduled_for,
          },
        });
        setMessage("A result has already been submitted for this fixture. The result has been preserved and the reschedule request has been closed.");
        await load();
        return;
      }
      const wipeFrames = await client.from("frames").delete().eq("match_id", request.match_id);
      if (wipeFrames.error) {
        setBusyId(null);
        setMessage(wipeFrames.error.message);
        return;
      }
      const rejectSubmissions = await client
        .from("result_submissions")
        .update({
          status: "rejected",
          reviewed_by_user_id: admin.userId,
          reviewed_at: new Date().toISOString(),
          note: "Fixture rescheduled by Super User.",
        })
        .eq("match_id", request.match_id)
        .neq("status", "rejected");
      if (rejectSubmissions.error) {
        setBusyId(null);
        setMessage(rejectSubmissions.error.message);
        return;
      }
      const matchUpdate = await client
        .from("matches")
        .update({
          status: "pending",
          winner_player_id: null,
        })
        .eq("id", request.match_id);
      if (matchUpdate.error) {
        setBusyId(null);
        setMessage(matchUpdate.error.message);
        return;
      }
    }

    const requestUpdate = await client
      .from("league_reschedule_requests")
      .update({
        status: nextStatus,
        reviewed_by_user_id: admin.userId,
        reviewed_at: new Date().toISOString(),
      })
      .eq("id", request.id);
    setBusyId(null);
    if (requestUpdate.error) {
      setMessage(requestUpdate.error.message);
      return;
    }
    const timing = timingLabel(request.original_scheduled_for, request.requested_scheduled_for);
    await logAudit(`league_reschedule_${nextStatus}`, {
      entityType: "match",
      entityId: request.match_id,
      summary: `Fixture request to play ${timing} ${nextStatus}.`,
      meta: { competitionId: request.competition_id, originalScheduledFor: request.original_scheduled_for, requestedScheduledFor: request.requested_scheduled_for, timing },
    });
    setMessage(nextStatus === "approved"
      ? `Fixture approved ${timing}. Result entry will follow the updated fixture week.`
      : "Fixture change request rejected.");
    await load();
  };

  const Surface = embedded ? "section" : "main";
  return (
    <Surface className={embedded ? "" : "min-h-screen bg-slate-100 p-6"}>
      <div className="mx-auto max-w-5xl space-y-4">
        <RequireAuth>
          {!embedded ? <ScreenHeader
            title="Reschedule Requests"
            eyebrow="League Admin"
            subtitle="Review fixture moves here. Submitted scores and other approvals are managed separately."
          /> : null}
          <MessageModal message={message} onClose={() => setMessage(null)} />

          {!admin.loading && !admin.isSuper ? (
            <section className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-rose-900">
              Super User access only.
            </section>
          ) : null}

          {admin.isSuper ? (
            <>
              <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <div role="group" aria-label="Request status" className="flex flex-wrap gap-2">
                  {requestTabs.map((tab) => (
                    <button key={tab.key} type="button" aria-pressed={status === tab.key} onClick={() => { setStatus(tab.key); setPage(0); }} className={`rounded-xl border px-4 py-2 text-sm font-bold ${status === tab.key ? "border-teal-800 bg-teal-800 text-white" : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"}`}>
                      {tab.label} ({matchingRequests.filter((request) => request.status === tab.key).length})
                    </button>
                  ))}
                </div>
                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  <label className="text-sm font-medium text-slate-700">Find a player
                    <input type="search" placeholder="e.g. Dave Gibbs" value={search} onChange={(event) => { setSearch(event.target.value); setPage(0); }} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2" />
                  </label>
                  <label className="text-sm font-medium text-slate-700">Competition
                    <select value={competitionFilter} onChange={(event) => { setCompetitionFilter(event.target.value); setPage(0); }} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2">
                      <option value="">All competitions</option>
                      {competitions.filter((competition) => requests.some((request) => request.competition_id === competition.id)).sort((a, b) => a.name.localeCompare(b.name)).map((competition) => <option key={competition.id} value={competition.id}>{competition.name}</option>)}
                    </select>
                  </label>
                </div>
              </section>

              <section className="space-y-3">
                {visibleRequests.map((request) => {
                  const { playerOne, playerTwo, requester } = requestNames(request);
                  const timing = timingLabel(request.original_scheduled_for, request.requested_scheduled_for);
                  return (
                    <div key={request.id} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                      <p className="text-lg font-semibold text-slate-900">{competitionNameById.get(request.competition_id) ?? "League competition"}</p>
                      <p className="mt-1 text-sm text-slate-600">
                        {playerOne} vs {playerTwo}
                      </p>
                      <p className="mt-2 text-sm text-slate-700">
                        Original week: {dateLabel(request.original_scheduled_for)} · {request.status === "approved" ? "Approved playing week" : "Requested week"}: {dateLabel(request.requested_scheduled_for)} · {timing}
                      </p>
                      {request.note ? <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950"><span className="font-semibold">Reason:</span> {request.note}</p> : null}
                      <p className="mt-1 text-xs text-slate-500">
                        Requested by {requester} on {decisionDateLabel(request.created_at)}
                        {request.reviewed_at ? ` · ${request.status === "approved" ? "Approved" : "Closed"} on ${decisionDateLabel(request.reviewed_at)}` : ""}
                      </p>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <Link href={`/matches/${request.match_id}`} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700">
                          Open fixture
                        </Link>
                        {request.status === "pending" ? <><button
                          type="button"
                          disabled={busyId === request.id}
                          onClick={() => void reviewRequest(request, "approved")}
                          className="rounded-lg bg-emerald-700 px-3 py-2 text-sm font-medium text-white disabled:opacity-60"
                        >
                          Approve request
                        </button>
                        <button
                          type="button"
                          disabled={busyId === request.id}
                          onClick={() => void reviewRequest(request, "rejected")}
                          className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-900 disabled:opacity-60"
                        >
                          Reject request
                        </button></> : null}
                      </div>
                    </div>
                  );
                })}
                {loading || !selectedRequests.length ? (
                  <div className="rounded-2xl border border-slate-200 bg-white p-4 text-slate-600 shadow-sm">
                    {loading ? "Loading reschedule requests…" : search.trim() || competitionFilter ? "No requests match these filters." : requestTabs.find((tab) => tab.key === status)?.empty}
                  </div>
                ) : null}
                {pageCount > 1 ? <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3 text-sm">
                  <button type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)} className="rounded-lg border border-slate-300 px-3 py-2 disabled:opacity-40">Previous</button>
                  <span>Page {currentPage + 1} of {pageCount}</span>
                  <button type="button" disabled={currentPage + 1 === pageCount} onClick={() => setPage(currentPage + 1)} className="rounded-lg border border-slate-300 px-3 py-2 disabled:opacity-40">Next</button>
                </div> : null}
              </section>
            </>
          ) : null}
        </RequireAuth>
      </div>
    </Surface>
  );
}
