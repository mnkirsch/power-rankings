-- ═══════════════════════════════════════════════════════════════════════════
--  Google / email sign-in + team links
--
--  Before this, every table let anyone with the public key insert, update and
--  (for proposals) delete anything. After it:
--    • reads stay public, as before
--    • members write only as the Sleeper account the commissioner linked to
--      their sign-in (member_links, status = 'approved')
--    • commissioner-only actions check app_admins
--
--  Run this together with the matching site update: the old site's
--  username-only login can't write anything once these policies are in.
-- ═══════════════════════════════════════════════════════════════════════════

-- ── Who is commissioner ────────────────────────────────────────────────────
-- Seed by hand once, after the commissioner's first sign-in:
--   insert into public.app_admins (auth_user_id)
--   select id from auth.users where email = '<commissioner email>';
create table if not exists public.app_admins (
  auth_user_id uuid primary key references auth.users (id) on delete cascade,
  added_at     timestamptz not null default now()
);
alter table public.app_admins enable row level security;

-- ── Which Sleeper account each sign-in speaks for ──────────────────────────
create table if not exists public.member_links (
  auth_user_id     uuid primary key default auth.uid()
                   references auth.users (id) on delete cascade,
  sleeper_user_id  text not null,
  sleeper_username text,
  display_name     text,
  status           text not null default 'pending'
                   check (status in ('pending', 'approved', 'rejected')),
  requested_at     timestamptz not null default now(),
  decided_at       timestamptz
);
-- One sign-in per Sleeper account once approved.
create unique index if not exists member_links_one_approved
  on public.member_links (sleeper_user_id) where status = 'approved';
alter table public.member_links enable row level security;

-- ── Helpers used by the policies ───────────────────────────────────────────
create or replace function public.is_commissioner()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.app_admins where auth_user_id = auth.uid());
$$;

create or replace function public.my_sleeper_id()
returns text language sql stable security definer set search_path = '' as $$
  select sleeper_user_id from public.member_links
  where auth_user_id = auth.uid() and status = 'approved';
$$;

revoke all on function public.is_commissioner() from public;
revoke all on function public.my_sleeper_id()   from public;
grant execute on function public.is_commissioner() to anon, authenticated;
grant execute on function public.my_sleeper_id()   to anon, authenticated;

-- ── Drop every old policy on the app's tables ──────────────────────────────
do $$
declare r record;
begin
  for r in
    select policyname, tablename from pg_policies
    where schemaname = 'public' and tablename in (
      'votes', 'ranking_history', 'weekly_summaries', 'league_settings',
      'proposals', 'proposal_replies', 'proposal_votes',
      'historical_seasons', 'historical_matchups', 'historical_efficiency',
      'app_admins', 'member_links')
  loop
    execute format('drop policy %I on public.%I', r.policyname, r.tablename);
  end loop;
end $$;

-- ── app_admins / member_links ──────────────────────────────────────────────
create policy "See own admin row" on public.app_admins
  for select to authenticated using (auth_user_id = auth.uid());

create policy "See own link, commissioner sees all" on public.member_links
  for select to authenticated
  using (auth_user_id = auth.uid() or public.is_commissioner());
create policy "Request a link for yourself" on public.member_links
  for insert to authenticated
  with check (auth_user_id = auth.uid() and status = 'pending' and decided_at is null);
create policy "Commissioner decides links" on public.member_links
  for update to authenticated
  using (public.is_commissioner()) with check (public.is_commissioner());
create policy "Withdraw own unapproved link, commissioner removes any" on public.member_links
  for delete to authenticated
  using ((auth_user_id = auth.uid() and status <> 'approved') or public.is_commissioner());

-- ── Public reads (unchanged behaviour) ─────────────────────────────────────
create policy "Read votes"            on public.votes                 for select using (true);
create policy "Read ranking history"  on public.ranking_history       for select using (true);
create policy "Read summaries"        on public.weekly_summaries      for select using (true);
create policy "Read settings"         on public.league_settings       for select using (true);
create policy "Read proposals"        on public.proposals             for select using (true);
create policy "Read replies"          on public.proposal_replies      for select using (true);
create policy "Read proposal votes"   on public.proposal_votes        for select using (true);
create policy "Read seasons"          on public.historical_seasons    for select using (true);
create policy "Read matchups"         on public.historical_matchups   for select using (true);
create policy "Read efficiency"       on public.historical_efficiency for select using (true);

-- ── Member writes: only as your linked Sleeper account ─────────────────────
create policy "Cast own ballot" on public.votes
  for insert to authenticated with check (voter_user_id = public.my_sleeper_id());
create policy "Change own ballot" on public.votes
  for update to authenticated
  using (voter_user_id = public.my_sleeper_id())
  with check (voter_user_id = public.my_sleeper_id());

create policy "Post own proposal" on public.proposals
  for insert to authenticated
  with check (author_user_id = public.my_sleeper_id() and status = 'open');

create policy "Post own reply" on public.proposal_replies
  for insert to authenticated with check (author_user_id = public.my_sleeper_id());

create policy "Vote on open proposals" on public.proposal_votes
  for insert to authenticated
  with check (
    voter_user_id = public.my_sleeper_id()
    and exists (select 1 from public.proposals p
                where p.id = proposal_id and p.status = 'voting'
                  and (p.vote_deadline is null or p.vote_deadline > now()))
  );
create policy "Change vote on open proposals" on public.proposal_votes
  for update to authenticated
  using (voter_user_id = public.my_sleeper_id())
  with check (
    voter_user_id = public.my_sleeper_id()
    and exists (select 1 from public.proposals p
                where p.id = proposal_id and p.status = 'voting'
                  and (p.vote_deadline is null or p.vote_deadline > now()))
  );

-- ── Commissioner-only writes ───────────────────────────────────────────────
create policy "Commissioner resets ballots" on public.votes
  for delete to authenticated using (public.is_commissioner());

create policy "Commissioner manages proposals" on public.proposals
  for update to authenticated using (public.is_commissioner()) with check (public.is_commissioner());
create policy "Commissioner deletes proposals" on public.proposals
  for delete to authenticated using (public.is_commissioner());
create policy "Commissioner deletes replies" on public.proposal_replies
  for delete to authenticated using (public.is_commissioner());

do $$
declare t text;
begin
  foreach t in array array['ranking_history', 'weekly_summaries', 'league_settings',
                           'historical_seasons', 'historical_matchups', 'historical_efficiency']
  loop
    execute format('create policy "Commissioner inserts" on public.%I for insert to authenticated with check (public.is_commissioner())', t);
    execute format('create policy "Commissioner updates" on public.%I for update to authenticated using (public.is_commissioner()) with check (public.is_commissioner())', t);
    execute format('create policy "Commissioner deletes" on public.%I for delete to authenticated using (public.is_commissioner())', t);
  end loop;
end $$;
