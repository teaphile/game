-- LORE CLUB — game engine, scoring and club operations.
--
-- State machine (per round):
--   answering -> guessing -> voting -> revealing -> completed
--   answering -> void            (fewer than 3 answers when the window closes)
-- Game status: lobby -> in_progress -> completed | cancelled
--
-- Transitions are only performed by _advance_round_if_ready(), which locks the
-- round and game rows, re-validates every condition and is safe to call many times.

-- ---------------------------------------------------------------------------
-- Shared utilities
-- ---------------------------------------------------------------------------
create or replace function public.require_user()
returns uuid
language plpgsql
stable
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  return v_uid;
end;
$$;

-- Fixed-window rate limiter. Increments only when the call is allowed, so a
-- rejected call does not need to commit anything to remain consistent.
create or replace function public.rate_limit_take(p_bucket text, p_max integer, p_window_seconds integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_row public.rate_limits%rowtype;
begin
  insert into public.rate_limits as rl (bucket, window_start, hits)
  values (p_bucket, v_now, 0)
  on conflict (bucket) do nothing;

  select * into v_row from public.rate_limits where bucket = p_bucket for update;

  if v_row.window_start < v_now - make_interval(secs => p_window_seconds) then
    v_row.window_start := v_now;
    v_row.hits := 0;
  end if;

  if v_row.hits >= p_max then
    raise exception 'rate_limited' using errcode = 'P0001';
  end if;

  update public.rate_limits
  set window_start = v_row.window_start, hits = v_row.hits + 1
  where bucket = p_bucket;
end;
$$;

create or replace function public.phase_seconds(p_mode text, p_phase text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case
    when p_mode = 'blitz' then
      case p_phase when 'answering' then 60 when 'guessing' then 45 when 'voting' then 25 else 0 end
    else
      case p_phase when 'answering' then 150 when 'guessing' then 120 when 'voting' then 60 else 0 end
  end;
$$;

-- Reveal is driven by the players; this is the auto-continue fallback.
create or replace function public.reveal_fallback_seconds(p_mode text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case when p_mode = 'blitz' then 30 else 60 end;
$$;

create or replace function public.display_name_of(p_user uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(nullif(btrim(p.display_name), ''), p.username, 'Player')
  from public.profiles p where p.id = p_user;
$$;

create or replace function public.is_onboarded(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.profiles p where p.id = p_user and p.username is not null and p.onboarded_at is not null);
$$;

-- ---------------------------------------------------------------------------
-- Clubs
-- ---------------------------------------------------------------------------
create or replace function public.create_club(p_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
  v_name text := btrim(coalesce(p_name, ''));
  v_club uuid;
begin
  if not public.is_onboarded(v_uid) then
    raise exception 'onboarding_required';
  end if;
  if char_length(v_name) < 2 or char_length(v_name) > 40 then
    raise exception 'invalid_club_name';
  end if;
  if (select count(*) from public.clubs c where c.owner_id = v_uid) >= 10 then
    raise exception 'club_limit_reached';
  end if;
  perform public.rate_limit_take('club_create:' || v_uid::text, 10, 86400);

  insert into public.clubs (name, owner_id) values (v_name, v_uid) returning id into v_club;
  insert into public.club_members (club_id, user_id, role) values (v_club, v_uid, 'owner');
  return v_club;
end;
$$;

create or replace function public.rename_club(p_club_id uuid, p_name text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
  v_name text := btrim(coalesce(p_name, ''));
begin
  if not exists (select 1 from public.clubs c where c.id = p_club_id and c.owner_id = v_uid) then
    raise exception 'owner_only';
  end if;
  if char_length(v_name) < 2 or char_length(v_name) > 40 then
    raise exception 'invalid_club_name';
  end if;
  update public.clubs set name = v_name where id = p_club_id;
end;
$$;

-- Removes a member from a club and detaches them from its games.
create or replace function public._detach_member(p_club_id uuid, p_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.club_members where club_id = p_club_id and user_id = p_user;
  -- Lobby seats are released; live games keep the record and mark the player as left.
  delete from public.game_players gp
  using public.games g
  where gp.game_id = g.id and g.club_id = p_club_id and gp.user_id = p_user and g.status = 'lobby';
  update public.game_players gp
  set left_at = now()
  from public.games g
  where gp.game_id = g.id and g.club_id = p_club_id and gp.user_id = p_user
    and g.status = 'in_progress' and gp.left_at is null;
end;
$$;

create or replace function public.leave_club(p_club_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
  v_owner uuid;
begin
  select owner_id into v_owner from public.clubs where id = p_club_id;
  if not found or not exists (select 1 from public.club_members m where m.club_id = p_club_id and m.user_id = v_uid) then
    raise exception 'not_a_member';
  end if;

  if v_owner = v_uid then
    if exists (select 1 from public.club_members m where m.club_id = p_club_id and m.user_id <> v_uid) then
      raise exception 'transfer_ownership_first';
    end if;
    delete from public.clubs where id = p_club_id;
    return;
  end if;

  perform public._detach_member(p_club_id, v_uid);
end;
$$;

create or replace function public.remove_club_member(p_club_id uuid, p_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
begin
  if not exists (select 1 from public.clubs c where c.id = p_club_id and c.owner_id = v_uid) then
    raise exception 'owner_only';
  end if;
  if p_user = v_uid then
    raise exception 'cannot_remove_self';
  end if;
  perform public._detach_member(p_club_id, p_user);
end;
$$;

create or replace function public.transfer_club_ownership(p_club_id uuid, p_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
begin
  if not exists (select 1 from public.clubs c where c.id = p_club_id and c.owner_id = v_uid) then
    raise exception 'owner_only';
  end if;
  if not exists (select 1 from public.club_members m where m.club_id = p_club_id and m.user_id = p_user) then
    raise exception 'target_not_member';
  end if;
  update public.club_members set role = 'member' where club_id = p_club_id and user_id = v_uid;
  update public.club_members set role = 'owner' where club_id = p_club_id and user_id = p_user;
  update public.clubs set owner_id = p_user where id = p_club_id;
end;
$$;

create or replace function public.delete_club(p_club_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
begin
  if not exists (select 1 from public.clubs c where c.id = p_club_id and c.owner_id = v_uid) then
    raise exception 'owner_only';
  end if;
  if exists (select 1 from public.games g where g.club_id = p_club_id and g.status = 'in_progress') then
    raise exception 'game_in_progress';
  end if;
  delete from public.clubs where id = p_club_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Invitations (token shown once; only its SHA-256 hash is stored)
-- ---------------------------------------------------------------------------
create or replace function public.rotate_club_invite(p_club_id uuid, p_days integer default 7)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
  v_token text;
  v_expires timestamptz;
  v_days integer := greatest(1, least(coalesce(p_days, 7), 30));
begin
  if not public.is_club_member(p_club_id) then
    raise exception 'not_a_member';
  end if;
  perform public.rate_limit_take('invite_rotate:' || v_uid::text, 20, 3600);

  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  v_expires := now() + make_interval(days => v_days);

  update public.club_invites set revoked_at = now()
  where club_id = p_club_id and revoked_at is null;

  insert into public.club_invites (club_id, token_hash, created_by, expires_at)
  values (p_club_id, encode(extensions.digest(v_token, 'sha256'), 'hex'), v_uid, v_expires);

  return jsonb_build_object('token', v_token, 'expires_at', v_expires);
end;
$$;

create or replace function public.revoke_club_invite(p_club_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
begin
  if not exists (select 1 from public.clubs c where c.id = p_club_id and c.owner_id = v_uid) then
    raise exception 'owner_only';
  end if;
  update public.club_invites set revoked_at = now() where club_id = p_club_id and revoked_at is null;
end;
$$;

create or replace function public.preview_club_invite(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
  v_club record;
begin
  -- Raises only when the bucket is already exhausted; each lookup is counted.
  perform public.rate_limit_take('invite_lookup:' || v_uid::text, 40, 3600);

  select c.id, c.name, i.expires_at into v_club
  from public.club_invites i
  join public.clubs c on c.id = i.club_id
  where i.token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex')
    and i.revoked_at is null and i.expires_at > now();

  -- Returned, not raised: a raised error would roll back the counted attempt.
  if not found then
    return jsonb_build_object('ok', false, 'error', 'invite_invalid');
  end if;

  return jsonb_build_object(
    'ok', true,
    'club_name', v_club.name,
    'expires_at', v_club.expires_at,
    'member_count', (select count(*) from public.club_members m where m.club_id = v_club.id),
    'already_member', exists (select 1 from public.club_members m where m.club_id = v_club.id and m.user_id = v_uid)
  );
end;
$$;

create or replace function public.join_club_by_token(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
  v_club uuid;
begin
  if not public.is_onboarded(v_uid) then
    raise exception 'onboarding_required';
  end if;
  perform public.rate_limit_take('invite_join:' || v_uid::text, 40, 3600);

  select i.club_id into v_club
  from public.club_invites i
  where i.token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex')
    and i.revoked_at is null and i.expires_at > now();

  -- Returned, not raised, so the attempt above remains counted.
  if v_club is null then
    return jsonb_build_object('ok', false, 'error', 'invite_invalid');
  end if;

  if exists (select 1 from public.club_members m where m.club_id = v_club and m.user_id = v_uid) then
    return jsonb_build_object('ok', true, 'club_id', v_club);
  end if;

  if (select count(*) from public.club_members m where m.club_id = v_club) >= 30 then
    return jsonb_build_object('ok', false, 'error', 'club_full');
  end if;

  insert into public.club_members (club_id, user_id, role) values (v_club, v_uid, 'member')
  on conflict (club_id, user_id) do nothing;

  return jsonb_build_object('ok', true, 'club_id', v_club);
end;
$$;

-- ---------------------------------------------------------------------------
-- Game lifecycle — lobby
-- ---------------------------------------------------------------------------
create or replace function public.create_game(p_club_id uuid, p_mode text, p_rounds integer, p_category text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
  v_game uuid;
  v_rounds smallint := coalesce(p_rounds, 5)::smallint;
begin
  if not public.is_club_member(p_club_id) then
    raise exception 'not_a_member';
  end if;
  if p_mode not in ('classic', 'blitz') then
    raise exception 'invalid_mode';
  end if;
  if p_mode = 'blitz' then
    if coalesce(p_rounds, 3) <> 3 then
      raise exception 'invalid_round_count';
    end if;
    v_rounds := 3;
  elsif v_rounds not in (3, 5, 7) then
    raise exception 'invalid_round_count';
  end if;
  if p_category not in ('any', 'funny', 'friendship', 'unexpected', 'chaos', 'hypothetical',
                        'childhood', 'personality', 'group_habits', 'embarrassing_light', 'what_would_you_do') then
    raise exception 'invalid_category';
  end if;
  if exists (select 1 from public.games g where g.club_id = p_club_id and g.status in ('lobby', 'in_progress')) then
    raise exception 'active_game_exists';
  end if;
  perform public.rate_limit_take('game_create:' || v_uid::text, 30, 3600);

  insert into public.games (club_id, created_by, mode, round_target, category)
  values (p_club_id, v_uid, p_mode, v_rounds, p_category)
  returning id into v_game;

  insert into public.game_players (game_id, user_id, ready) values (v_game, v_uid, true);
  return v_game;
end;
$$;

create or replace function public.update_game_settings(p_game_id uuid, p_mode text, p_rounds integer, p_category text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
  v_rounds smallint := coalesce(p_rounds, 5)::smallint;
begin
  if not exists (select 1 from public.games g where g.id = p_game_id and g.created_by = v_uid and g.status = 'lobby') then
    raise exception 'host_only';
  end if;
  if p_mode not in ('classic', 'blitz') then
    raise exception 'invalid_mode';
  end if;
  if p_mode = 'blitz' then
    if coalesce(p_rounds, 3) <> 3 then
      raise exception 'invalid_round_count';
    end if;
    v_rounds := 3;
  elsif v_rounds not in (3, 5, 7) then
    raise exception 'invalid_round_count';
  end if;
  if p_category not in ('any', 'funny', 'friendship', 'unexpected', 'chaos', 'hypothetical',
                        'childhood', 'personality', 'group_habits', 'embarrassing_light', 'what_would_you_do') then
    raise exception 'invalid_category';
  end if;
  update public.games set mode = p_mode, round_target = v_rounds, category = p_category where id = p_game_id;
  -- Changing the mode resets readiness so everyone re-confirms the rules.
  update public.game_players set ready = (user_id = v_uid) where game_id = p_game_id;
end;
$$;

create or replace function public.join_game(p_game_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
  g public.games%rowtype;
  v_active integer;
begin
  select * into g from public.games where id = p_game_id for update;
  if not found or not public.is_club_member(g.club_id) then
    raise exception 'game_not_found';
  end if;
  if g.status not in ('lobby', 'in_progress') then
    raise exception 'game_closed';
  end if;

  if exists (select 1 from public.game_players p where p.game_id = p_game_id and p.user_id = v_uid) then
    -- Reconnecting: clear a previous departure.
    update public.game_players set left_at = null where game_id = p_game_id and user_id = v_uid;
    return;
  end if;

  if g.status = 'in_progress' then
    raise exception 'game_already_started';
  end if;

  select count(*) into v_active from public.game_players p where p.game_id = p_game_id and p.left_at is null;
  if v_active >= 8 then
    raise exception 'game_full';
  end if;

  insert into public.game_players (game_id, user_id) values (p_game_id, v_uid);
end;
$$;

create or replace function public.set_ready(p_game_id uuid, p_ready boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
begin
  if not exists (
    select 1 from public.games g
    join public.game_players p on p.game_id = g.id
    where g.id = p_game_id and g.status = 'lobby' and p.user_id = v_uid and p.left_at is null
  ) then
    raise exception 'not_in_lobby';
  end if;
  update public.game_players set ready = coalesce(p_ready, false)
  where game_id = p_game_id and user_id = v_uid;
end;
$$;

create or replace function public.leave_game(p_game_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
  g public.games%rowtype;
begin
  select * into g from public.games where id = p_game_id for update;
  if not found or not exists (select 1 from public.game_players p where p.game_id = p_game_id and p.user_id = v_uid) then
    raise exception 'not_a_player';
  end if;

  if g.status = 'lobby' then
    if g.created_by = v_uid then
      update public.games set status = 'cancelled', completed_at = now() where id = p_game_id;
    else
      delete from public.game_players where game_id = p_game_id and user_id = v_uid;
    end if;
  elsif g.status = 'in_progress' then
    -- Progress is preserved; the player can rejoin from the same game page.
    update public.game_players set left_at = now() where game_id = p_game_id and user_id = v_uid;
  end if;
end;
$$;

create or replace function public.cancel_game(p_game_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
begin
  if not exists (select 1 from public.games g where g.id = p_game_id and g.created_by = v_uid and g.status in ('lobby', 'in_progress')) then
    raise exception 'host_only';
  end if;
  update public.games set status = 'cancelled', completed_at = now() where id = p_game_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Round lifecycle
-- ---------------------------------------------------------------------------
create or replace function public._pick_prompt(p_game_id uuid, p_mode text, p_category text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_club uuid;
  v_prompt text;
begin
  select club_id into v_club from public.games where id = p_game_id;

  -- Prefer prompts not used in this club during the last 30 days.
  select p.id into v_prompt
  from public.prompts p
  where p.is_active and p.suitable and p_mode = any (p.modes)
    and (p_category = 'any' or p.category = p_category)
    and not exists (
      select 1 from public.game_rounds r
      join public.games g on g.id = r.game_id
      where g.club_id = v_club and r.prompt_id = p.id and r.created_at > now() - interval '30 days')
    and not exists (select 1 from public.game_rounds r where r.game_id = p_game_id and r.prompt_id = p.id)
  order by random()
  limit 1;

  if v_prompt is null then
    select p.id into v_prompt
    from public.prompts p
    where p.is_active and p.suitable and p_mode = any (p.modes)
      and (p_category = 'any' or p.category = p_category)
      and not exists (select 1 from public.game_rounds r where r.game_id = p_game_id and r.prompt_id = p.id)
    order by random()
    limit 1;
  end if;

  if v_prompt is null then
    raise exception 'no_prompts_available';
  end if;
  return v_prompt;
end;
$$;

create or replace function public._start_round(p_game_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  g public.games%rowtype;
  v_round uuid;
  v_no smallint;
begin
  select * into g from public.games where id = p_game_id;
  v_no := (g.current_round_no + 1)::smallint;

  insert into public.game_rounds (game_id, round_no, prompt_id, phase, answer_deadline)
  values (
    p_game_id, v_no, public._pick_prompt(p_game_id, g.mode, g.category), 'answering',
    now() + make_interval(secs => public.phase_seconds(g.mode, 'answering'))
  )
  returning id into v_round;

  update public.games set current_round_no = v_no where id = p_game_id;
  return v_round;
end;
$$;

create or replace function public.start_game(p_game_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
  g public.games%rowtype;
  v_active integer;
  v_unready integer;
begin
  select * into g from public.games where id = p_game_id for update;
  if not found or g.created_by is distinct from v_uid then
    raise exception 'host_only';
  end if;
  if g.status <> 'lobby' then
    raise exception 'not_in_lobby';
  end if;

  select count(*) into v_active from public.game_players p where p.game_id = p_game_id and p.left_at is null;
  if v_active < 3 then
    raise exception 'need_three_players';
  end if;
  if v_active > 8 then
    raise exception 'too_many_players';
  end if;

  select count(*) into v_unready
  from public.game_players p
  where p.game_id = p_game_id and p.left_at is null and p.user_id <> v_uid and not p.ready;
  if v_unready > 0 then
    raise exception 'players_not_ready';
  end if;

  update public.games set status = 'in_progress', started_at = now() where id = p_game_id;
  perform public._start_round(p_game_id);
end;
$$;

-- Lock ordering: round, then game. Every submit or advance path follows this order.
create or replace function public._advance_round_if_ready(p_round_id uuid, p_force boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.game_rounds%rowtype;
  g public.games%rowtype;
  v_now timestamptz := now();
  v_active integer;
  v_done integer;
  v_answers integer;
  v_expected integer;
begin
  select * into r from public.game_rounds where id = p_round_id for update;
  if not found then
    return;
  end if;
  select * into g from public.games where id = r.game_id for update;

  -- Stale or finished rounds never advance.
  if g.status <> 'in_progress' or g.current_round_no <> r.round_no then
    return;
  end if;

  select count(*) into v_active from public.game_players p where p.game_id = g.id and p.left_at is null;
  if v_active < 3 then
    update public.games set status = 'cancelled', completed_at = v_now where id = g.id;
    return;
  end if;

  if r.phase = 'answering' then
    select count(*) into v_done
    from public.round_answer_owners o
    join public.game_players p on p.game_id = g.id and p.user_id = o.user_id and p.left_at is null
    where o.round_id = r.id;

    select count(*) into v_answers from public.round_answers a where a.round_id = r.id;

    if v_done >= v_active or v_now >= r.answer_deadline then
      if v_answers < 3 then
        update public.game_rounds set phase = 'void', completed_at = v_now where id = r.id;
        perform public._start_round(g.id);
      else
        update public.round_answers a
        set display_no = s.rn
        from (
          select id, row_number() over (order by random()) as rn
          from public.round_answers where round_id = r.id
        ) s
        where a.id = s.id;

        update public.game_rounds
        set phase = 'guessing',
            guess_deadline = v_now + make_interval(secs => public.phase_seconds(g.mode, 'guessing'))
        where id = r.id;
      end if;
    end if;

  elsif r.phase = 'guessing' then
    select count(*) into v_answers from public.round_answers a where a.round_id = r.id;

    -- A complete guess set covers every answer that is not the guesser's own.
    select count(*) into v_done
    from public.game_players p
    where p.game_id = g.id and p.left_at is null
      and (select count(*) from public.round_guesses gu
           where gu.round_id = r.id and gu.guesser_id = p.user_id)
          = v_answers - (case when exists (
              select 1 from public.round_answer_owners o
              where o.round_id = r.id and o.user_id = p.user_id) then 1 else 0 end);

    if v_done >= v_active or v_now >= r.guess_deadline then
      update public.game_rounds
      set phase = 'voting',
          vote_deadline = v_now + make_interval(secs => public.phase_seconds(g.mode, 'voting'))
      where id = r.id;
    end if;

  elsif r.phase = 'voting' then
    select count(*) into v_done
    from public.game_players p
    where p.game_id = g.id and p.left_at is null
      and exists (select 1 from public.round_votes v where v.round_id = r.id and v.voter_id = p.user_id);

    if v_done >= v_active or v_now >= r.vote_deadline then
      perform public._score_round(r.id);
      update public.game_rounds set phase = 'revealing', revealed_at = v_now where id = r.id;
    end if;

  elsif r.phase = 'revealing' then
    if p_force or v_now >= r.revealed_at + make_interval(secs => public.reveal_fallback_seconds(g.mode)) then
      update public.game_rounds set phase = 'completed', completed_at = v_now where id = r.id;

      if (select count(*) from public.game_rounds gr where gr.game_id = g.id and gr.phase = 'completed') >= g.round_target then
        update public.games set status = 'completed', completed_at = v_now where id = g.id;
        perform public._award_achievements(g.id);
      else
        perform public._start_round(g.id);
      end if;
    end if;
  end if;
end;
$$;

create or replace function public.advance_game(p_round_id uuid, p_force boolean default false)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
  v_game uuid;
begin
  select game_id into v_game from public.game_rounds where id = p_round_id;
  if v_game is null or not exists (
    select 1 from public.game_players p where p.game_id = v_game and p.user_id = v_uid and p.left_at is null
  ) then
    raise exception 'not_active_player';
  end if;
  perform public._advance_round_if_ready(p_round_id, coalesce(p_force, false));
end;
$$;

create or replace function public._require_active_round(p_round_id uuid, p_uid uuid)
returns public.game_rounds
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.game_rounds%rowtype;
  g public.games%rowtype;
begin
  select * into r from public.game_rounds where id = p_round_id for update;
  if not found then
    raise exception 'round_not_found';
  end if;
  select * into g from public.games where id = r.game_id;
  if g.status <> 'in_progress' or g.current_round_no <> r.round_no then
    raise exception 'round_not_current';
  end if;
  if not exists (
    select 1 from public.game_players p where p.game_id = g.id and p.user_id = p_uid and p.left_at is null
  ) then
    raise exception 'not_active_player';
  end if;
  return r;
end;
$$;

create or replace function public.submit_answer(p_round_id uuid, p_body text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
  r public.game_rounds%rowtype;
  v_body text := btrim(coalesce(p_body, ''));
  v_answer uuid;
begin
  r := public._require_active_round(p_round_id, v_uid);
  if r.phase <> 'answering' then
    raise exception 'wrong_phase';
  end if;
  if now() > r.answer_deadline then
    perform public._advance_round_if_ready(p_round_id, false);
    raise exception 'answer_window_closed';
  end if;
  if char_length(v_body) < 1 or char_length(v_body) > 180 then
    raise exception 'invalid_answer_length';
  end if;
  perform public.rate_limit_take('answer:' || v_uid::text, 60, 3600);

  select a.id into v_answer
  from public.round_answer_owners o
  join public.round_answers a on a.id = o.answer_id
  where o.round_id = p_round_id and o.user_id = v_uid;

  if v_answer is null then
    insert into public.round_answers (round_id, body) values (p_round_id, v_body) returning id into v_answer;
    insert into public.round_answer_owners (answer_id, round_id, user_id, author_name_snapshot)
    values (v_answer, p_round_id, v_uid, public.display_name_of(v_uid));
  else
    update public.round_answers set body = v_body where id = v_answer;
  end if;

  perform public._advance_round_if_ready(p_round_id, false);
end;
$$;

create or replace function public.submit_guesses(p_round_id uuid, p_guesses jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
  r public.game_rounds%rowtype;
  v_expected integer;
  v_count integer;
  v_valid boolean;
begin
  r := public._require_active_round(p_round_id, v_uid);
  if r.phase <> 'guessing' then
    raise exception 'wrong_phase';
  end if;
  if now() > r.guess_deadline then
    perform public._advance_round_if_ready(p_round_id, false);
    raise exception 'guess_window_closed';
  end if;
  if p_guesses is null or jsonb_typeof(p_guesses) <> 'array' then
    raise exception 'invalid_guesses';
  end if;
  perform public.rate_limit_take('guess:' || v_uid::text, 60, 3600);

  select count(*) into v_expected
  from public.round_answers a
  where a.round_id = p_round_id
    and not exists (select 1 from public.round_answer_owners o where o.answer_id = a.id and o.user_id = v_uid);

  select count(*) into v_count from jsonb_array_elements(p_guesses);
  if v_count <> v_expected then
    raise exception 'incomplete_guesses';
  end if;

  with items as (
    select (e->>'answer_id')::uuid as answer_id, (e->>'author_id')::uuid as author_id
    from jsonb_array_elements(p_guesses) e
  ),
  candidates as (
    select o.user_id as author_id
    from public.round_answer_owners o
    where o.round_id = p_round_id and o.user_id is not null and o.user_id <> v_uid
  ),
  own_free as (
    select a.id
    from public.round_answers a
    where a.round_id = p_round_id
      and not exists (select 1 from public.round_answer_owners o where o.answer_id = a.id and o.user_id = v_uid)
  )
  select
    (select count(*) = count(distinct answer_id) and count(*) = count(distinct author_id)
            and count(*) = v_expected
     from items)
    and not exists (
      select 1 from items i
      where i.answer_id is null or i.author_id is null
         or not exists (select 1 from own_free f where f.id = i.answer_id)
         or not exists (select 1 from candidates c where c.author_id = i.author_id)
    )
  into v_valid;

  if not coalesce(v_valid, false) then
    raise exception 'invalid_guesses';
  end if;

  delete from public.round_guesses where round_id = p_round_id and guesser_id = v_uid;
  insert into public.round_guesses (round_id, guesser_id, answer_id, suspected_author_id)
  select p_round_id, v_uid, (e->>'answer_id')::uuid, (e->>'author_id')::uuid
  from jsonb_array_elements(p_guesses) e;

  perform public._advance_round_if_ready(p_round_id, false);
end;
$$;

create or replace function public.submit_vote(p_round_id uuid, p_answer_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
  r public.game_rounds%rowtype;
begin
  r := public._require_active_round(p_round_id, v_uid);
  if r.phase <> 'voting' then
    raise exception 'wrong_phase';
  end if;
  if now() > r.vote_deadline then
    perform public._advance_round_if_ready(p_round_id, false);
    raise exception 'vote_window_closed';
  end if;
  if not exists (select 1 from public.round_answers a where a.id = p_answer_id and a.round_id = p_round_id) then
    raise exception 'invalid_answer';
  end if;
  if public.owns_answer(p_answer_id) then
    raise exception 'cannot_vote_own_answer';
  end if;
  perform public.rate_limit_take('vote:' || v_uid::text, 60, 3600);

  insert into public.round_votes (round_id, voter_id, answer_id)
  values (p_round_id, v_uid, p_answer_id)
  on conflict (round_id, voter_id) do update set answer_id = excluded.answer_id, created_at = now();

  perform public._advance_round_if_ready(p_round_id, false);
end;
$$;

-- ---------------------------------------------------------------------------
-- Scoring (authoritative). Runs once per round, under the round lock, at the
-- voting -> revealing transition. Rules:
--   correct identification  +2 to guesser
--   fooled guesser          +1 to answer author (per wrong guess)
--   nobody identified       +2 mystery bonus to author (only if guessed at all)
--   funniest (sole winner)  +2 to author; tie -> +1 to each tied author
--   perfect detective       +2 when every guess in the set is correct
-- ---------------------------------------------------------------------------
create or replace function public._score_round(p_round_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.round_scores (round_id, user_id)
  select p_round_id, p.user_id
  from public.game_players p
  join public.game_rounds r on r.game_id = p.game_id
  where r.id = p_round_id
  on conflict (round_id, user_id) do nothing;

  -- Detective points and guess statistics.
  with g as (
    select gu.guesser_id, (gu.suspected_author_id = o.user_id) as correct
    from public.round_guesses gu
    join public.round_answer_owners o on o.answer_id = gu.answer_id
    where gu.round_id = p_round_id
  ),
  stats as (
    select guesser_id, count(*) as made, count(*) filter (where correct) as correct_n
    from g group by guesser_id
  )
  update public.round_scores rs
  set guesses_made = s.made,
      correct_guesses = s.correct_n,
      detective_points = (s.correct_n * 2)::smallint,
      perfect_points = case when s.made > 0 and s.correct_n = s.made then 2 else 0 end
  from stats s
  where rs.round_id = p_round_id and rs.user_id = s.guesser_id;

  -- Fooled and mystery points for answer authors.
  with g as (
    select gu.answer_id, o.user_id as owner_id, (gu.suspected_author_id = o.user_id) as correct
    from public.round_guesses gu
    join public.round_answer_owners o on o.answer_id = gu.answer_id
    where gu.round_id = p_round_id
  ),
  per_answer as (
    select answer_id, owner_id, count(*) as guessers, count(*) filter (where correct) as correct_n
    from g group by answer_id, owner_id
  ),
  owner_agg as (
    select owner_id,
           sum(guessers - correct_n)::int as fooled,
           sum(case when correct_n = 0 and guessers > 0 then 2 else 0 end)::int as mystery
    from per_answer group by owner_id
  )
  update public.round_scores rs
  set fooled_points = oa.fooled::smallint,
      fooled_others = oa.fooled::smallint,
      mystery_points = oa.mystery::smallint
  from owner_agg oa
  where rs.round_id = p_round_id and rs.user_id = oa.owner_id;

  -- Funniest answer.
  with tallies as (
    select a.id as answer_id, o.user_id as owner_id,
           (select count(*) from public.round_votes v where v.answer_id = a.id) as votes
    from public.round_answers a
    join public.round_answer_owners o on o.answer_id = a.id
    where a.round_id = p_round_id and o.user_id is not null
  ),
  top as (select coalesce(max(votes), 0) as mx from tallies),
  winners as (select t.owner_id from tallies t, top where t.votes = top.mx and top.mx > 0),
  nw as (select count(*) as n from winners)
  update public.round_scores rs
  set vote_points = (case when (select n from nw) = 1 then 2 else 1 end)::smallint,
      votes_won = 1
  from winners w
  where rs.round_id = p_round_id and rs.user_id = w.owner_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Achievements (static catalogue, awarded once per user)
-- ---------------------------------------------------------------------------
create or replace function public._award_achievements(p_game_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_club uuid;
begin
  select club_id into v_club from public.games where id = p_game_id;

  -- First Round: played at least one completed round.
  insert into public.user_achievements (user_id, achievement_code, awarded_game_id)
  select distinct rs.user_id, 'first_round', p_game_id
  from public.round_scores rs join public.game_rounds r on r.id = rs.round_id
  where r.game_id = p_game_id and r.phase = 'completed'
  on conflict do nothing;

  -- Perfect Detective.
  insert into public.user_achievements (user_id, achievement_code, awarded_game_id)
  select distinct rs.user_id, 'perfect_detective', p_game_id
  from public.round_scores rs join public.game_rounds r on r.id = rs.round_id
  where r.game_id = p_game_id and rs.perfect_points > 0
  on conflict do nothing;

  -- Master Bluffer: fooled three or more players in one round.
  insert into public.user_achievements (user_id, achievement_code, awarded_game_id)
  select distinct rs.user_id, 'master_bluffer', p_game_id
  from public.round_scores rs join public.game_rounds r on r.id = rs.round_id
  where r.game_id = p_game_id and rs.fooled_others >= 3
  on conflict do nothing;

  -- Crowd Favourite: won the funniest-answer vote twice in one game.
  insert into public.user_achievements (user_id, achievement_code, awarded_game_id)
  select rs.user_id, 'crowd_favourite', p_game_id
  from public.round_scores rs join public.game_rounds r on r.id = rs.round_id
  where r.game_id = p_game_id
  group by rs.user_id
  having sum(rs.votes_won) >= 2
  on conflict do nothing;

  -- Legendary Answer: a single answer collected three or more votes.
  insert into public.user_achievements (user_id, achievement_code, awarded_game_id)
  select distinct o.user_id, 'legendary_answer', p_game_id
  from public.round_answers a
  join public.round_answer_owners o on o.answer_id = a.id
  join public.game_rounds r on r.id = a.round_id
  where r.game_id = p_game_id and o.user_id is not null
    and (select count(*) from public.round_votes v where v.answer_id = a.id) >= 3
  on conflict do nothing;

  -- Five Games Completed (club-wide history).
  insert into public.user_achievements (user_id, achievement_code, awarded_game_id)
  select gp.user_id, 'five_games', p_game_id
  from public.game_players gp
  join public.games g on g.id = gp.game_id
  where gp.game_id = p_game_id
    and (select count(*) from public.game_players gp2
         join public.games g2 on g2.id = gp2.game_id
         where gp2.user_id = gp.user_id and g2.status = 'completed') >= 5
  on conflict do nothing;

  -- Consistent Champion: top scorer in three completed games.
  insert into public.user_achievements (user_id, achievement_code, awarded_game_id)
  select distinct t.user_id, 'consistent_champion', p_game_id
  from (
    select rs.user_id, sum(rs.total_points) as pts
    from public.round_scores rs join public.game_rounds r on r.id = rs.round_id
    where r.game_id = p_game_id and r.phase = 'completed'
    group by rs.user_id
  ) t
  where t.pts = (select max(x.pts) from (
      select sum(rs2.total_points) as pts
      from public.round_scores rs2 join public.game_rounds r2 on r2.id = rs2.round_id
      where r2.game_id = p_game_id and r2.phase = 'completed'
      group by rs2.user_id) x)
    and (select count(*) from (
      select g3.id
      from public.games g3
      join public.game_rounds r3 on r3.game_id = g3.id
      join public.round_scores rs3 on rs3.round_id = r3.id
      where g3.club_id = v_club and g3.status = 'completed' and rs3.user_id = t.user_id
      group by g3.id
      having sum(rs3.total_points) = (
        select max(y.s) from (
          select sum(rs4.total_points) as s
          from public.round_scores rs4 join public.game_rounds r4 on r4.id = rs4.round_id
          where r4.game_id = g3.id group by rs4.user_id) y)
    ) wins) >= 3
  on conflict do nothing;
end;
$$;

-- ---------------------------------------------------------------------------
-- Read model: one RPC returns everything a room needs for the current moment.
-- Anonymity rules are enforced here:
--   * answers and authors are only exposed from guessing onward;
--   * guesses and votes are only exposed to their owner until reveal;
--   * authorship is only attached to answers after the round is revealed.
-- ---------------------------------------------------------------------------
create or replace function public.get_game_state(p_game_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
  g public.games%rowtype;
  r public.game_rounds%rowtype;
  v_players jsonb;
  v_round jsonb := null;
  v_answers jsonb := '[]'::jsonb;
  v_candidates jsonb := '[]'::jsonb;
  v_my_guesses jsonb := '[]'::jsonb;
  v_reveal jsonb := null;
  v_totals jsonb := '[]'::jsonb;
  v_history jsonb := '[]'::jsonb;
  v_my_answer jsonb := null;
  v_my_vote uuid := null;
  v_my_guess_count integer := 0;
  v_expected integer := 0;
  v_submitted jsonb := '[]'::jsonb;
  v_is_player boolean;
begin
  select * into g from public.games where id = p_game_id;
  if not found or not public.is_club_member(g.club_id) then
    raise exception 'game_not_found';
  end if;

  v_is_player := exists (select 1 from public.game_players p where p.game_id = g.id and p.user_id = v_uid and p.left_at is null);

  select coalesce(jsonb_agg(jsonb_build_object(
      'user_id', p.user_id,
      'username', pr.username,
      'display_name', coalesce(nullif(btrim(pr.display_name), ''), pr.username),
      'avatar_key', pr.avatar_key,
      'ready', p.ready,
      'active', p.left_at is null,
      'is_host', p.user_id = g.created_by,
      'is_me', p.user_id = v_uid
    ) order by p.joined_at), '[]'::jsonb)
  into v_players
  from public.game_players p
  join public.profiles pr on pr.id = p.user_id
  where p.game_id = g.id;

  select * into r from public.game_rounds gr where gr.game_id = g.id order by gr.round_no desc limit 1;

  if found then
    select count(*) into v_expected from public.round_answers a where a.round_id = r.id;

    select coalesce(jsonb_agg(o.user_id), '[]'::jsonb) into v_submitted
    from public.round_answer_owners o where o.round_id = r.id and o.user_id is not null;

    select jsonb_build_object('id', a.id, 'body', a.body) into v_my_answer
    from public.round_answer_owners o join public.round_answers a on a.id = o.answer_id
    where o.round_id = r.id and o.user_id = v_uid;

    select answer_id into v_my_vote from public.round_votes where round_id = r.id and voter_id = v_uid;

    select count(*) into v_my_guess_count from public.round_guesses where round_id = r.id and guesser_id = v_uid;

    if r.phase in ('guessing', 'voting', 'revealing', 'completed') then
      select coalesce(jsonb_agg(jsonb_build_object(
          'id', a.id,
          'display_no', a.display_no,
          'body', a.body,
          'is_mine', exists (select 1 from public.round_answer_owners o where o.answer_id = a.id and o.user_id = v_uid)
        ) order by a.display_no), '[]'::jsonb)
      into v_answers
      from public.round_answers a where a.round_id = r.id;

      select coalesce(jsonb_agg(jsonb_build_object(
          'user_id', pr.id, 'username', pr.username,
          'display_name', coalesce(nullif(btrim(pr.display_name), ''), pr.username),
          'avatar_key', pr.avatar_key) order by pr.username), '[]'::jsonb)
      into v_candidates
      from public.round_answer_owners o
      join public.profiles pr on pr.id = o.user_id
      where o.round_id = r.id and o.user_id is not null and o.user_id <> v_uid;

      select coalesce(jsonb_agg(jsonb_build_object('answer_id', gu.answer_id, 'author_id', gu.suspected_author_id)), '[]'::jsonb)
      into v_my_guesses
      from public.round_guesses gu where gu.round_id = r.id and gu.guesser_id = v_uid;
    end if;

    if r.phase in ('revealing', 'completed') then
      select jsonb_build_object(
        'answers', (
          select coalesce(jsonb_agg(jsonb_build_object(
              'id', a.id,
              'display_no', a.display_no,
              'body', a.body,
              'author', jsonb_build_object(
                 'user_id', o.user_id,
                 'name', o.author_name_snapshot,
                 'username', pr.username,
                 'avatar_key', pr.avatar_key),
              'votes', (select count(*) from public.round_votes v where v.answer_id = a.id),
              'identified_by', (select coalesce(jsonb_agg(gp.username order by gp.username), '[]'::jsonb)
                                from public.round_guesses gu
                                join public.profiles gp on gp.id = gu.guesser_id
                                where gu.answer_id = a.id and gu.suspected_author_id = o.user_id),
              'fooled', (select coalesce(jsonb_agg(gp.username order by gp.username), '[]'::jsonb)
                         from public.round_guesses gu
                         join public.profiles gp on gp.id = gu.guesser_id
                         where gu.answer_id = a.id and gu.suspected_author_id is distinct from o.user_id)
            ) order by a.display_no), '[]'::jsonb)
          from public.round_answers a
          join public.round_answer_owners o on o.answer_id = a.id
          left join public.profiles pr on pr.id = o.user_id
          where a.round_id = r.id
        ),
        'guesses', (
          select coalesce(jsonb_agg(jsonb_build_object(
              'answer_id', gu.answer_id,
              'guesser', gp.username,
              'suspected', sp.username,
              'correct', gu.suspected_author_id = o.user_id
            )), '[]'::jsonb)
          from public.round_guesses gu
          join public.round_answer_owners o on o.answer_id = gu.answer_id
          join public.profiles gp on gp.id = gu.guesser_id
          join public.profiles sp on sp.id = gu.suspected_author_id
          where gu.round_id = r.id
        ),
        'scores', (
          select coalesce(jsonb_agg(jsonb_build_object(
              'user_id', rs.user_id,
              'username', pr.username,
              'detective', rs.detective_points,
              'fooled', rs.fooled_points,
              'mystery', rs.mystery_points,
              'vote', rs.vote_points,
              'perfect', rs.perfect_points,
              'total', rs.total_points,
              'correct_guesses', rs.correct_guesses,
              'guesses_made', rs.guesses_made
            ) order by rs.total_points desc, pr.username), '[]'::jsonb)
          from public.round_scores rs join public.profiles pr on pr.id = rs.user_id
          where rs.round_id = r.id
        )
      ) into v_reveal;
    end if;

    v_round := jsonb_build_object(
      'id', r.id,
      'round_no', r.round_no,
      'phase', r.phase,
      'prompt', (select pt.body from public.prompts pt where pt.id = r.prompt_id),
      'prompt_category', (select pt.category from public.prompts pt where pt.id = r.prompt_id),
      'deadline', case r.phase
        when 'answering' then r.answer_deadline
        when 'guessing' then r.guess_deadline
        when 'voting' then r.vote_deadline
        else null end,
      'server_now', now(),
      'answer_count', v_expected,
      'submitted_user_ids', v_submitted,
      'my_answer', v_my_answer,
      'my_vote_answer_id', v_my_vote,
      'my_guess_count', v_my_guess_count,
      'expected_guess_count', v_expected - (case when v_my_answer is null then 0 else 1 end)
    );

    select coalesce(jsonb_agg(jsonb_build_object(
        'round_no', gr.round_no,
        'phase', gr.phase,
        'prompt', pt.body,
        'completed_at', gr.completed_at
      ) order by gr.round_no), '[]'::jsonb)
    into v_history
    from public.game_rounds gr join public.prompts pt on pt.id = gr.prompt_id
    where gr.game_id = g.id and gr.phase in ('revealing', 'completed', 'void');

    select coalesce(jsonb_agg(jsonb_build_object(
        'user_id', t.user_id, 'username', pr.username, 'total', t.total
      ) order by t.total desc, pr.username), '[]'::jsonb)
    into v_totals
    from (
      select rs.user_id, sum(rs.total_points)::int as total
      from public.round_scores rs
      join public.game_rounds gr on gr.id = rs.round_id
      where gr.game_id = g.id and gr.phase in ('revealing', 'completed')
      group by rs.user_id
    ) t
    join public.profiles pr on pr.id = t.user_id;
  end if;

  return jsonb_build_object(
    'game', jsonb_build_object(
      'id', g.id,
      'club_id', g.club_id,
      'mode', g.mode,
      'status', g.status,
      'round_target', g.round_target,
      'category', g.category,
      'current_round_no', g.current_round_no,
      'created_by', g.created_by,
      'created_at', g.created_at,
      'completed_at', g.completed_at,
      'is_host', g.created_by = v_uid
    ),
    'viewer', jsonb_build_object('user_id', v_uid, 'is_player', v_is_player),
    'players', v_players,
    'can_start', g.status = 'lobby' and g.created_by = v_uid,
    'round', v_round,
    'answers', v_answers,
    'candidates', v_candidates,
    'my_guesses', v_my_guesses,
    'reveal', v_reveal,
    'totals', v_totals,
    'history', v_history
  );
end;
$$;
