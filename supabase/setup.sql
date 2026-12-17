create table if not exists public.game_state (
  id text primary key,
  next_player_id integer not null default 1,
  players jsonb not null default '[]'::jsonb,
  unassigned_scores jsonb not null default '[]'::jsonb,
  rules jsonb not null default '{}'::jsonb,
  quests jsonb not null default '{"global":null,"players":[]}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.game_state
  add column if not exists next_player_id integer not null default 1,
  add column if not exists players jsonb not null default '[]'::jsonb,
  add column if not exists unassigned_scores jsonb not null default '[]'::jsonb,
  add column if not exists rules jsonb not null default '{}'::jsonb,
  add column if not exists quests jsonb not null default '{"global":null,"players":[]}'::jsonb,
  add column if not exists updated_at timestamptz not null default now();

alter table public.game_state enable row level security;

grant usage on schema public to anon, authenticated;
grant select, insert, update on table public.game_state to anon, authenticated;

drop policy if exists "Public game state read" on public.game_state;
drop policy if exists "Public game state insert" on public.game_state;
drop policy if exists "Public game state update" on public.game_state;
drop policy if exists "Public game state delete" on public.game_state;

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
      and tablename = 'game_state'
  ) then
    alter publication supabase_realtime add table public.game_state;
  end if;
end
$$;
Y