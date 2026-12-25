-- LORE CLUB — helper predicates, Row Level Security and privilege grants.
-- Helper functions are SECURITY DEFINER with an empty search_path so that RLS
-- policies can consult membership without recursing into RLS-protected tables.

create or replace function public.current_user_id()
returns uuid
language sql
stable
set search_path = ''
as $$
  select auth.uid();
$$;

create or replace function public.is_club_member(p_club_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.club_members m
    where m.club_id = p_club_id and m.user_id = auth.uid()
  );
$$;

create or replace function public.club_of_game(p_game_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select g.club_id from public.games g where g.id = p_game_id;
$$;

create or replace function public.club_of_round(p_round_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select g.club_id
  from public.game_rounds r
  join public.games g on g.id = r.game_id
  where r.id = p_round_id;
$$;

create or replace function public.round_is_revealed(p_round_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.game_rounds r
    where r.id = p_round_id and r.phase in ('revealing', 'completed')
  );
$$;

create or replace function public.round_reached_guessing(p_round_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.game_rounds r
    where r.id = p_round_id and r.phase in ('guessing', 'voting', 'revealing', 'completed')
  );
$$;

create or replace function public.shares_club_with(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.club_members mine
    join public.club_members theirs on theirs.club_id = mine.club_id
    where mine.user_id = auth.uid() and theirs.user_id = p_user_id
  );
$$;

create or replace function public.owns_answer(p_answer_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.round_answer_owners o
    where o.answer_id = p_answer_id and o.user_id = auth.uid()
  );
$$;

create or replace function public.is_game_player(p_game_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.game_players p
    where p.game_id = p_game_id and p.user_id = auth.uid()
  );
$$;

-- ---------------------------------------------------------------------------
-- Enable RLS on every table exposed through the Data API.
-- ---------------------------------------------------------------------------
alter table public.profiles            enable row level security;
alter table public.user_settings       enable row level security;
alter table public.clubs               enable row level security;
alter table public.club_members        enable row level security;
alter table public.club_invites        enable row level security;
alter table public.prompts             enable row level security;
alter table public.games               enable row level security;
alter table public.game_players        enable row level security;
alter table public.game_rounds         enable row level security;
alter table public.round_answers       enable row level security;
alter table public.round_answer_owners enable row level security;
alter table public.round_guesses       enable row level security;
alter table public.round_votes         enable row level security;
alter table public.round_scores        enable row level security;
alter table public.achievements        enable row level security;
alter table public.user_achievements   enable row level security;
alter table public.content_reports     enable row level security;
alter table public.rate_limits         enable row level security;

-- profiles: read self and co-members; update only own editable columns.
create policy profiles_select on public.profiles for select to authenticated
  using (id = auth.uid() or public.shares_club_with(id));

create policy profiles_update_own on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- user_settings: strictly private.
create policy user_settings_select_own on public.user_settings for select to authenticated
  using (user_id = auth.uid());
create policy user_settings_update_own on public.user_settings for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- clubs & membership: members only.
create policy clubs_select_members on public.clubs for select to authenticated
  using (public.is_club_member(id));
create policy club_members_select on public.club_members for select to authenticated
  using (public.is_club_member(club_id));

-- club_invites: no client policy at all (hash only, handled by functions).

-- prompts: readable catalogue of active prompts.
create policy prompts_select_active on public.prompts for select to authenticated
  using (is_active and suitable);

create policy games_select_members on public.games for select to authenticated
  using (public.is_club_member(club_id));
create policy game_players_select on public.game_players for select to authenticated
  using (public.is_club_member(public.club_of_game(game_id)));

create policy game_rounds_select on public.game_rounds for select to authenticated
  using (public.is_club_member(public.club_of_game(game_id)));

-- Anonymous answers: owner always sees own text; members see the pool only from
-- guessing onward, so nothing leaks during the answering phase.
create policy round_answers_select on public.round_answers for select to authenticated
  using (
    public.owns_answer(id)
    or (public.round_reached_guessing(round_id)
        and public.is_club_member(public.club_of_round(round_id)))
  );

-- Author mapping: strictly protected until the reveal.
create policy round_answer_owners_select on public.round_answer_owners for select to authenticated
  using (
    user_id = auth.uid()
    or (public.round_is_revealed(round_id)
        and public.is_club_member(public.club_of_round(round_id)))
  );

create policy round_guesses_select on public.round_guesses for select to authenticated
  using (
    guesser_id = auth.uid()
    or (public.round_is_revealed(round_id)
        and public.is_club_member(public.club_of_round(round_id)))
  );

create policy round_votes_select on public.round_votes for select to authenticated
  using (
    voter_id = auth.uid()
    or (public.round_is_revealed(round_id)
        and public.is_club_member(public.club_of_round(round_id)))
  );

create policy round_scores_select on public.round_scores for select to authenticated
  using (
    public.round_is_revealed(round_id)
    and public.is_club_member(public.club_of_round(round_id))
  );

create policy achievements_select on public.achievements for select to authenticated
  using (true);

create policy user_achievements_select on public.user_achievements for select to authenticated
  using (user_id = auth.uid() or public.shares_club_with(user_id));

create policy content_reports_select_own on public.content_reports for select to authenticated
  using (reporter_id = auth.uid());

-- rate_limits: no client policy; only security-definer functions touch it.

-- ---------------------------------------------------------------------------
-- Privileges. Start from zero for the anon and authenticated roles, then grant
-- exactly what the client needs. All writes go through functions.
-- ---------------------------------------------------------------------------
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

grant select on public.profiles, public.user_settings, public.clubs, public.club_members,
  public.prompts, public.games, public.game_players, public.game_rounds,
  public.round_answers, public.round_answer_owners, public.round_guesses,
  public.round_votes, public.round_scores, public.achievements,
  public.user_achievements, public.content_reports
  to authenticated;

-- Column-level write access for the only direct write paths.
grant update (username, display_name, avatar_key, onboarded_at) on public.profiles to authenticated;
grant update (theme, sound_enabled, reduce_motion, time_capsule_opt_in) on public.user_settings to authenticated;

-- Functions: nothing executable by default; each RPC is granted explicitly later.
revoke execute on all functions in schema public from public, anon, authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;
alter default privileges in schema public revoke all on tables from anon, authenticated;

-- Helpers used inside RLS need execute for the querying role.
grant execute on function public.is_club_member(uuid) to authenticated;
grant execute on function public.club_of_game(uuid) to authenticated;
grant execute on function public.club_of_round(uuid) to authenticated;
grant execute on function public.round_is_revealed(uuid) to authenticated;
grant execute on function public.round_reached_guessing(uuid) to authenticated;
grant execute on function public.shares_club_with(uuid) to authenticated;
grant execute on function public.owns_answer(uuid) to authenticated;
grant execute on function public.is_game_player(uuid) to authenticated;
grant execute on function public.current_user_id() to authenticated;
