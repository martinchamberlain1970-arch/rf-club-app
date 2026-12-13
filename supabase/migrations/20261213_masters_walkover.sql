begin;
set local lock_timeout = '5s';
alter table public.frames add column if not exists masters_walkover_award boolean not null default false;

create or replace function public.award_masters_walkover(p_match_id uuid, p_winner_id uuid, p_actor_id uuid)
returns integer language plpgsql security invoker set search_path = '' as $$
declare
  fixture public.matches%rowtype;
  event public.competitions%rowtype;
  awarded integer;
begin
  select * into fixture from public.matches where id = p_match_id for update;
  if not found or fixture.status not in ('pending', 'in_progress') or fixture.is_archived
     or fixture.player1_id is null or fixture.player2_id is null or fixture.player1_id = fixture.player2_id
     or p_winner_id is null or p_winner_id not in (fixture.player1_id, fixture.player2_id) then
    raise exception 'Choose a player in an open fixture.';
  end if;
  select * into event from public.competitions where id = fixture.competition_id;
  if not found or event.competition_format <> 'league' or event.is_archived or event.is_completed
     or event.league_schedule_mode = 'one_day' or event.sport_type not in ('pool_8_ball', 'pool_9_ball', 'snooker')
     or lower(trim(event.name)) not in ('greenhithe legion masters 2026','greenhithe legion masters pool 2026','greenhithe legion masters snooker 2026') then
    raise exception 'This option is only for live Masters Pool and Snooker league fixtures.';
  end if;
  if exists (select 1 from public.result_submissions where match_id = p_match_id and status in ('pending','approved'))
     or exists (select 1 from public.league_reschedule_requests where match_id = p_match_id and status = 'pending') then
    raise exception 'Review the pending result or reschedule before awarding a walkover.';
  end if;
  if exists (select 1 from public.frames where match_id = p_match_id and (winner_player_id is not null or team1_points <> 0 or team2_points <> 0)) then
    raise exception 'Scores have already been entered. Review the fixture before awarding a walkover.';
  end if;
  awarded := case when event.sport_type = 'snooker' then 1 else 3 end;
  delete from public.frames where match_id = p_match_id;
  insert into public.frames (match_id, frame_number, owner_user_id, winner_player_id, is_walkover_award, masters_walkover_award)
    select p_match_id, n, coalesce(fixture.owner_user_id, p_actor_id), p_winner_id, true, true from generate_series(1, awarded) n;
  update public.matches set status = 'complete', winner_player_id = p_winner_id where id = p_match_id;
  insert into public.audit_logs (actor_user_id, actor_role, action, entity_type, entity_id, summary, meta)
    values (p_actor_id, 'owner', 'match_walkover_awarded', 'match', p_match_id::text,
      'Super User awarded a Masters walkover.', jsonb_build_object('competition_id', event.id, 'winner_player_id', p_winner_id, 'awardedScore', awarded || '-0', 'league_points', case when event.sport_type = 'snooker' then 0 else 3 end));
  return awarded;
end;
$$;

revoke all on function public.award_masters_walkover(uuid,uuid,uuid) from public, anon, authenticated;
grant execute on function public.award_masters_walkover(uuid,uuid,uuid) to service_role;
commit;
