begin;
create table if not exists public.masters_walkover_requests (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references public.matches(id) on delete cascade,
  player_id uuid not null references public.players(id),
  winner_id uuid not null references public.players(id),
  kind text not null check (kind in ('concede','claim')),
  note text not null check (char_length(trim(note)) between 10 and 500),
  status text not null default 'pending' check (status in ('pending','approved','declined','closed')),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz
);
create unique index if not exists one_pending_masters_walkover_per_player on public.masters_walkover_requests(match_id,player_id) where status='pending';
alter table public.masters_walkover_requests enable row level security;
revoke all on public.masters_walkover_requests from public, anon, authenticated;
grant select (match_id,status) on public.masters_walkover_requests to authenticated;
grant all on public.masters_walkover_requests to service_role;
drop policy if exists masters_walkover_staff_flags on public.masters_walkover_requests;
create policy masters_walkover_staff_flags on public.masters_walkover_requests for select to authenticated
  using (exists (select 1 from public.app_users where id=auth.uid() and role in ('owner','admin')));

create or replace function public.submit_masters_walkover_request(p_match_id uuid,p_player_id uuid,p_kind text,p_note text)
returns uuid language plpgsql security invoker set search_path='' as $$
declare fixture public.matches%rowtype; event public.competitions%rowtype; request_id uuid;
begin
  select * into fixture from public.matches where id=p_match_id for update;
  if not found or fixture.is_archived or fixture.status not in ('pending','in_progress')
    or fixture.player1_id is null or fixture.player2_id is null or fixture.player1_id=fixture.player2_id
    or p_player_id is null or p_player_id not in (fixture.player1_id,fixture.player2_id) then
    raise exception 'You can only make a request for your own open fixture.';
  end if;
  select * into event from public.competitions where id=fixture.competition_id;
  if not found or event.is_archived or event.is_completed or event.competition_format<>'league' or event.league_schedule_mode='one_day'
    or lower(trim(event.name)) not in ('greenhithe legion masters 2026','greenhithe legion masters pool 2026','greenhithe legion masters snooker 2026') then
    raise exception 'Requests are only available for live Masters league fixtures.';
  end if;
  if exists (select 1 from public.result_submissions where match_id=p_match_id and status in ('pending','approved')) then
    raise exception 'A result has already been submitted. The organiser will review that result.';
  end if;
  insert into public.masters_walkover_requests (match_id,player_id,winner_id,kind,note)
    values (p_match_id,p_player_id,case when p_kind='claim' then p_player_id when p_player_id=fixture.player1_id then fixture.player2_id else fixture.player1_id end,p_kind,trim(p_note))
    returning id into request_id;
  return request_id;
end;
$$;
revoke all on function public.submit_masters_walkover_request(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.submit_masters_walkover_request(uuid,uuid,text,text) to service_role;

create or replace function public.close_masters_walkover_requests()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.status='complete' and old.status is distinct from new.status then
    if new.winner_player_id is null and exists (select 1 from public.masters_walkover_requests where match_id=new.id and status='pending') then
      raise exception 'Review or decline the walkover request before voiding this fixture.';
    end if;
    update public.masters_walkover_requests r set reviewed_at=now(), status=case when r.winner_id=new.winner_player_id and
      exists (select 1 from public.frames where match_id=new.id and masters_walkover_award) then 'approved' else 'closed' end
      where r.match_id=new.id and r.status='pending';
  end if;
  return new;
end;
$$;
revoke all on function public.close_masters_walkover_requests() from public,anon,authenticated;
drop trigger if exists close_masters_walkover_requests on public.matches;
create trigger close_masters_walkover_requests before update of status on public.matches for each row execute function public.close_masters_walkover_requests();
commit;
