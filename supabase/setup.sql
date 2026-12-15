create table if not exists public.game_players (
  player_id integer primary key,
  seconds_remaining integer not null default 300,
  seconds_score integer not null default 0,
  timer_adjustment_seconds integer not null default 0,
  actions jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.game_players add column if not exists seconds_remaining integer not null default 300;
alter table public.game_players add column if not exists seconds_score integer not null default 0;
alter table public.game_players add column if not exists timer_adjustment_seconds integer not null default 0;
alter table public.game_players add column if not exists actions jsonb not null default '{}'::jsonb;
alter table public.game_players add column if not exists updated_at timestamptz not null default now();

alter table public.game_players enable row level security;

create table if not exists public.game_state (
  id text primary key,
  next_player_id integer not null default 1,
  players jsonb not null default '[]'::jsonb,
  unassigned_scores jsonb not null default '[]'::jsonb,
  rules jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.game_state enable row level security;

grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on table public.game_state to anon, authenticated;
grant select, insert, update, delete on table public.game_players to anon, authenticated;

drop policy if exists "Public game player read" on public.game_players;
drop policy if exists "Public game player insert" on public.game_players;
drop policy if exists "Public game player update" on public.game_players;
drop policy if exists "Public game player delete" on public.game_players;

create policy "Public game player read" on public.game_players for select using (true);
create policy "Public game player insert" on public.game_players for insert with check (true);
create policy "Public game player update" on public.game_players for update using (true) with check (true);
create policy "Public game player delete" on public.game_players for delete using (true);

drop policy if exists "Public game state read" on public.game_state;
drop policy if exists "Public game state insert" on public.game_state;
drop policy if exists "Public game state update" on public.game_state;

create policy "Public game state read"
  on public.game_state
  for select
  using (true);

create policy "Public game state insert"
  on public.game_state
  for insert
  with check (true);

create policy "Public game state update"
  on public.game_state
  for update
  using (true)
  with check (true);

insert into public.game_state (id)
values ('main')
on conflict (id) do nothing;

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'game_players'
  ) then
    alter publication supabase_realtime add table public.game_players;
  end if;

  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'game_state'
  ) then
    alter publication supabase_realtime add table public.game_state;
  end if;
end
$$;
