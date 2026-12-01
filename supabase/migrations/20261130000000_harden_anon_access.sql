-- Unfreeze: tighten what the public (anon) key can do.
--
-- Review before applying. Table and column names come from index.html.
-- The browser only ever holds the publishable key, so anything anon can do
-- is available to anyone who views the page source.

-- ---------------------------------------------------------------------------
-- 0. Remove the permissive policies that exist on the live project.
--    "Allow anon read non-expired links" let any visitor list every live reference record.
--    "Allow anon select telemetry" let any visitor read all telemetry rows.
-- ---------------------------------------------------------------------------
drop policy if exists "Allow anon read non-expired links" on public.ephemeral_unstuck_links;
drop policy if exists "Allow anon update step progress" on public.ephemeral_unstuck_links;
drop policy if exists "Allow anon insert ephemeral links" on public.ephemeral_unstuck_links;
drop policy if exists "Allow anon select telemetry" on public.pdlc_telemetry_events;
drop policy if exists "Allow anon insert telemetry" on public.pdlc_telemetry_events;

-- ---------------------------------------------------------------------------
-- 1. Reference records ("Save 24h Reference")
-- ---------------------------------------------------------------------------
alter table public.ephemeral_unstuck_links
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists expires_at timestamptz not null default (now() + interval '24 hours');

create unique index if not exists ephemeral_unstuck_links_resume_code_key
  on public.ephemeral_unstuck_links (resume_code);

alter table public.ephemeral_unstuck_links enable row level security;

-- Anonymous clients may no longer list or read the table. Lookup goes through the
-- function below, which returns at most one unexpired row for an exact code.
revoke all on public.ephemeral_unstuck_links from anon, authenticated;
grant insert on public.ephemeral_unstuck_links to anon;

drop policy if exists "anon insert reference" on public.ephemeral_unstuck_links;
create policy "anon insert reference"
  on public.ephemeral_unstuck_links
  for insert
  to anon
  with check (
    expires_at > now()
    and expires_at <= now() + interval '25 hours'
    and pg_column_size(steps_json) <= 20000
  );

create or replace function public.get_unstuck_link(p_code text)
returns setof public.ephemeral_unstuck_links
language sql
stable
security definer
set search_path = public
as $$
  select *
  from public.ephemeral_unstuck_links
  where resume_code = upper(p_code)
    and expires_at > now()
  limit 1;
$$;

revoke all on function public.get_unstuck_link(text) from public;
grant execute on function public.get_unstuck_link(text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Telemetry: insert-only for anon, with a size cap on metadata
-- ---------------------------------------------------------------------------
alter table public.pdlc_telemetry_events enable row level security;
revoke all on public.pdlc_telemetry_events from anon, authenticated;
grant insert on public.pdlc_telemetry_events to anon;

drop policy if exists "anon insert telemetry" on public.pdlc_telemetry_events;
create policy "anon insert telemetry"
  on public.pdlc_telemetry_events
  for insert
  to anon
  with check (
    pg_column_size(metadata) <= 2000
    and char_length(event_type) <= 64
  );

-- ---------------------------------------------------------------------------
-- 3. Server-side rate limiting, used by the Edge Function (service role only)
-- ---------------------------------------------------------------------------
create table if not exists public.unfreeze_rate_limits (
  bucket_key text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (bucket_key, window_start)
);

alter table public.unfreeze_rate_limits enable row level security;
revoke all on public.unfreeze_rate_limits from anon, authenticated;

create or replace function public.consume_rate_limit(p_key text, p_max integer, p_window_seconds integer)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_window timestamptz := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  v_hits integer;
begin
  insert into public.unfreeze_rate_limits (bucket_key, window_start, hits)
  values (p_key, v_window, 1)
  on conflict (bucket_key, window_start)
  do update set hits = public.unfreeze_rate_limits.hits + 1
  returning hits into v_hits;

  -- Old windows are no longer needed.
  delete from public.unfreeze_rate_limits where window_start < now() - interval '1 day';

  return v_hits <= p_max;
end;
$$;

revoke all on function public.consume_rate_limit(text, integer, integer) from public;
grant execute on function public.consume_rate_limit(text, integer, integer) to service_role;
