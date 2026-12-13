-- Deploy the validated player request endpoint before disabling legacy direct
-- browser inserts. Existing rows and review policies stay intact.
alter policy league_reschedule_requests_insert on public.league_reschedule_requests with check (false);
