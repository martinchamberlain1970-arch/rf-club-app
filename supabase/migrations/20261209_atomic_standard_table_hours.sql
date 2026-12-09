begin;

create or replace function public.replace_standard_table_booking_hours(p_table_ids uuid[], p_open_hours jsonb)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if coalesce(cardinality(p_table_ids), 0) not between 1 and 2
    or (select count(*) from public.cue_tables where id = any(p_table_ids) and is_active) <> cardinality(p_table_ids)
  then
    raise exception 'Choose one or two active cue tables.';
  end if;

  perform 1 from public.cue_tables where id = any(p_table_ids) order by id for update;
  delete from public.table_booking_hours where table_id = any(p_table_ids);
  insert into public.table_booking_hours (table_id, weekday, opens_at, closes_at)
  select t.id, h.weekday, h.opens_at, h.closes_at
  from unnest(p_table_ids) as t(id)
  cross join jsonb_to_recordset(p_open_hours) as h(weekday smallint, opens_at time, closes_at time);
end;
$$;

revoke all on function public.replace_standard_table_booking_hours(uuid[], jsonb) from public, anon, authenticated;
grant execute on function public.replace_standard_table_booking_hours(uuid[], jsonb) to service_role;

commit;
