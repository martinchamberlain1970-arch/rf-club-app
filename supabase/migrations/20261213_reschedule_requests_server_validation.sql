-- Deploy the validated player request endpoint before removing the legacy
-- direct browser insert policy. Existing rows and review policies stay intact.
drop policy if exists league_reschedule_requests_insert on public.league_reschedule_requests;
