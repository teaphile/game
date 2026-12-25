-- LORE CLUB — statistics, leaderboards, LORE Vault, reports, data export, account deletion
-- and the explicit list of RPCs granted to signed-in users.

-- ---------------------------------------------------------------------------
-- Leaderboard. Week and month boundaries are computed in Asia/Kolkata so that
-- "this week" means the same thing for every member of an Indian club.
-- ---------------------------------------------------------------------------
create or replace function public.club_leaderboard(p_club_id uuid, p_period text default 'all')
returns table (
  user_id uuid,
  username text,
  display_name text,
  avatar_key text,
  total_points integer,
  rounds_played integer,
  game_wins integer,
  detective_accuracy numeric,
  bluff_points integer,
  votes_won integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
  v_start timestamptz;
begin
  if not public.is_club_member(p_club_id) then
    raise exception 'not_a_member';
  end if;

  v_start := case p_period
    when 'week' then date_trunc('week', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata'
    when 'month' then date_trunc('month', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata'
    else '-infinity'::timestamptz
  end;

  return query
  with scored as (
    select rs.user_id, rs.round_id, r.game_id, rs.total_points, rs.guesses_made, rs.correct_guesses,
           rs.fooled_points, rs.mystery_points, rs.votes_won
    from public.round_scores rs
    join public.game_rounds r on r.id = rs.round_id
    join public.games g on g.id = r.game_id
    where g.club_id = p_club_id and r.phase = 'completed' and r.completed_at >= v_start
  ),
  game_totals as (
    select s.game_id, s.user_id, sum(s.total_points)::int as total
    from scored s group by s.game_id, s.user_id
  ),
  game_wins as (
    select gt.user_id, count(*)::int as wins
    from game_totals gt
    where gt.total > 0 and gt.total = (select max(x.total) from game_totals x where x.game_id = gt.game_id)
    group by gt.user_id
  ),
  agg as (
    select s.user_id,
           sum(s.total_points)::int as total_points,
           count(distinct s.round_id)::int as rounds_played,
           sum(s.guesses_made)::int as guesses,
           sum(s.correct_guesses)::int as correct,
           sum(s.fooled_points + s.mystery_points)::int as bluff,
           sum(s.votes_won)::int as votes_won
    from scored s group by s.user_id
  )
  select cm.user_id,
         p.username,
         coalesce(nullif(btrim(p.display_name), ''), p.username) as display_name,
         p.avatar_key,
         coalesce(a.total_points, 0),
         coalesce(a.rounds_played, 0),
         coalesce(gw.wins, 0),
         case when coalesce(a.guesses, 0) > 0 then round(a.correct::numeric / a.guesses, 3) else null end,
         coalesce(a.bluff, 0),
         coalesce(a.votes_won, 0)
  from public.club_members cm
  join public.profiles p on p.id = cm.user_id
  left join agg a on a.user_id = cm.user_id
  left join game_wins gw on gw.user_id = cm.user_id
  where cm.club_id = p_club_id
  order by coalesce(a.total_points, 0) desc, coalesce(gw.wins, 0) desc, p.username;
end;
$$;

-- Group personality: labels derived only from stored statistics, with minimum
-- sample sizes so that a single round never creates a label.
create or replace function public.club_personality(p_club_id uuid)
returns table (label text, username text, detail text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
begin
  if not public.is_club_member(p_club_id) then
    raise exception 'not_a_member';
  end if;

  return query
  with per_user as (
    select p.username,
           sum(rs.guesses_made)::int as guesses,
           sum(rs.correct_guesses)::int as correct,
           sum(rs.fooled_others)::int as fooled,
           sum(rs.mystery_points)::int as mystery,
           sum(rs.votes_won)::int as wins,
           sum(rs.total_points)::int as total
    from public.round_scores rs
    join public.game_rounds r on r.id = rs.round_id
    join public.games g on g.id = r.game_id
    join public.profiles p on p.id = rs.user_id
    where g.club_id = p_club_id and r.phase = 'completed'
    group by p.username
  ),
  best_detective as (
    select u.username, u.correct, u.guesses from per_user u
    where u.guesses >= 5 order by (u.correct::numeric / u.guesses) desc, u.guesses desc, u.username limit 1
  ),
  worst_detective as (
    select u.username, u.correct, u.guesses from per_user u
    where u.guesses >= 5 order by (u.correct::numeric / u.guesses) asc, u.guesses desc, u.username limit 1
  ),
  bluffer as (
    select u.username, u.fooled from per_user u where u.fooled > 0 order by u.fooled desc, u.username limit 1
  ),
  favourite as (
    select u.username, u.wins from per_user u where u.wins > 0 order by u.wins desc, u.username limit 1
  ),
  mysterious as (
    select u.username, u.mystery from per_user u where u.mystery > 0 order by u.mystery desc, u.username limit 1
  )
  select 'The Best Detective'::text, bd.username,
         (round(bd.correct::numeric * 100 / bd.guesses) || '% correct over ' || bd.guesses || ' guesses')::text
  from best_detective bd
  union all
  select 'The Consistently Wrong Guesser', wd.username,
         (round(wd.correct::numeric * 100 / wd.guesses) || '% correct over ' || wd.guesses || ' guesses')
  from worst_detective wd
  where not exists (select 1 from best_detective b where b.username = wd.username)
  union all
  select 'The Ultimate Bluffer', b.username, (b.fooled || ' players fooled')
  from bluffer b
  union all
  select 'The Crowd Favourite', f.username, (f.wins || ' funniest-answer wins')
  from favourite f
  union all
  select 'The Most Mysterious Player', m.username, (m.mystery || ' mystery bonus points')
  from mysterious m;
end;
$$;

-- ---------------------------------------------------------------------------
-- LORE Vault: paginated archive of revealed answers in a club.
-- ---------------------------------------------------------------------------
create or replace function public.club_vault(
  p_club_id uuid,
  p_sort text default 'recent',
  p_author_id uuid default null,
  p_search text default null,
  p_category text default null,
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_limit integer default 20,
  p_offset integer default 0
)
returns table (
  answer_id uuid,
  body text,
  author_user_id uuid,
  author_name text,
  round_no smallint,
  game_id uuid,
  mode text,
  prompt text,
  category text,
  completed_at timestamptz,
  votes integer,
  identified_count integer,
  fooled_count integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
  v_limit integer := greatest(1, least(coalesce(p_limit, 20), 50));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
begin
  if not public.is_club_member(p_club_id) then
    raise exception 'not_a_member';
  end if;

  return query
  select a.id,
         a.body,
         o.user_id,
         o.author_name_snapshot,
         r.round_no,
         g.id,
         g.mode,
         pt.body,
         pt.category,
         r.completed_at,
         (select count(*)::int from public.round_votes v where v.answer_id = a.id),
         (select count(*)::int from public.round_guesses gu where gu.answer_id = a.id and gu.suspected_author_id = o.user_id),
         (select count(*)::int from public.round_guesses gu where gu.answer_id = a.id and gu.suspected_author_id is distinct from o.user_id)
  from public.round_answers a
  join public.round_answer_owners o on o.answer_id = a.id
  join public.game_rounds r on r.id = a.round_id
  join public.games g on g.id = r.game_id
  join public.prompts pt on pt.id = r.prompt_id
  where g.club_id = p_club_id
    and r.phase = 'completed'
    and (p_author_id is null or o.user_id = p_author_id)
    and (v_search is null or position(lower(v_search) in lower(a.body)) > 0)
    and (p_category is null or p_category = 'any' or pt.category = p_category)
    and (p_from is null or r.completed_at >= p_from)
    and (p_to is null or r.completed_at < p_to)
  order by
    case when p_sort = 'top' then (select count(*) from public.round_votes v where v.answer_id = a.id) end desc nulls last,
    r.completed_at desc,
    a.id
  limit v_limit offset v_offset;
end;
$$;

-- ---------------------------------------------------------------------------
-- Personal statistics and profile data
-- ---------------------------------------------------------------------------
create or replace function public.my_stats()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
  v_result jsonb;
begin
  select jsonb_build_object(
    'games_played', (
      select count(*) from public.game_players gp join public.games g on g.id = gp.game_id
      where gp.user_id = v_uid and g.status = 'completed'),
    'total_points', (
      select coalesce(sum(rs.total_points), 0) from public.round_scores rs
      join public.game_rounds r on r.id = rs.round_id
      where rs.user_id = v_uid and r.phase = 'completed'),
    'rounds_played', (
      select count(*) from public.round_scores rs
      join public.game_rounds r on r.id = rs.round_id
      where rs.user_id = v_uid and r.phase = 'completed'),
    'detective_accuracy', (
      select case when sum(rs.guesses_made) > 0
                  then round(sum(rs.correct_guesses)::numeric / sum(rs.guesses_made), 3) end
      from public.round_scores rs join public.game_rounds r on r.id = rs.round_id
      where rs.user_id = v_uid and r.phase = 'completed'),
    'bluff_points', (
      select coalesce(sum(rs.fooled_points + rs.mystery_points), 0) from public.round_scores rs
      join public.game_rounds r on r.id = rs.round_id
      where rs.user_id = v_uid and r.phase = 'completed'),
    'best_round', (
      select coalesce(max(rs.total_points), 0) from public.round_scores rs
      join public.game_rounds r on r.id = rs.round_id
      where rs.user_id = v_uid and r.phase = 'completed'),
    'favourite_mode', (
      select g.mode from public.game_players gp join public.games g on g.id = gp.game_id
      where gp.user_id = v_uid and g.status = 'completed'
      group by g.mode order by count(*) desc, g.mode limit 1),
    'achievements', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'code', a.code, 'name', a.name, 'description', a.description, 'awarded_at', ua.awarded_at)
          order by ua.awarded_at), '[]'::jsonb)
      from public.user_achievements ua join public.achievements a on a.code = ua.achievement_code
      where ua.user_id = v_uid)
  ) into v_result;
  return v_result;
end;
$$;

-- Full personal export (GDPR-style). Contains only data that belongs to the caller
-- or that the caller already sees: their answers, guesses, votes and scores.
create or replace function public.export_my_data()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
begin
  return jsonb_build_object(
    'exported_at', now(),
    'profile', (select to_jsonb(p) - 'id' from public.profiles p where p.id = v_uid),
    'settings', (select to_jsonb(s) - 'user_id' from public.user_settings s where s.user_id = v_uid),
    'clubs', (select coalesce(jsonb_agg(jsonb_build_object('club', c.name, 'role', m.role, 'joined_at', m.joined_at)), '[]'::jsonb)
              from public.club_members m join public.clubs c on c.id = m.club_id where m.user_id = v_uid),
    'games', (select coalesce(jsonb_agg(jsonb_build_object(
                'game_id', g.id, 'mode', g.mode, 'status', g.status, 'created_at', g.created_at)), '[]'::jsonb)
              from public.game_players gp join public.games g on g.id = gp.game_id where gp.user_id = v_uid),
    'answers', (select coalesce(jsonb_agg(jsonb_build_object('round_id', a.round_id, 'body', a.body, 'created_at', a.created_at)), '[]'::jsonb)
                from public.round_answers a join public.round_answer_owners o on o.answer_id = a.id where o.user_id = v_uid),
    'votes', (select coalesce(jsonb_agg(jsonb_build_object('round_id', v.round_id, 'created_at', v.created_at)), '[]'::jsonb)
              from public.round_votes v where v.voter_id = v_uid),
    'scores', (select coalesce(jsonb_agg(jsonb_build_object(
                'round_id', rs.round_id, 'total_points', rs.total_points,
                'detective', rs.detective_points, 'fooled', rs.fooled_points,
                'mystery', rs.mystery_points, 'vote', rs.vote_points, 'perfect', rs.perfect_points)), '[]'::jsonb)
              from public.round_scores rs where rs.user_id = v_uid),
    'achievements', (select coalesce(jsonb_agg(jsonb_build_object('code', ua.achievement_code, 'awarded_at', ua.awarded_at)), '[]'::jsonb)
                     from public.user_achievements ua where ua.user_id = v_uid)
  );
end;
$$;

-- Account deletion. Removes the Auth account and every row that is personal to it.
-- Other members' history is kept: authored answers are anonymised, not deleted.
create or replace function public.delete_my_account(p_confirm text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
begin
  if coalesce(p_confirm, '') <> 'DELETE' then
    raise exception 'confirmation_required';
  end if;
  if exists (
    select 1 from public.game_players gp join public.games g on g.id = gp.game_id
    where gp.user_id = v_uid and g.status = 'in_progress' and gp.left_at is null
  ) then
    raise exception 'leave_active_game_first';
  end if;
  if exists (
    select 1 from public.clubs c
    where c.owner_id = v_uid
      and exists (select 1 from public.club_members m where m.club_id = c.id and m.user_id <> v_uid)
  ) then
    raise exception 'transfer_ownership_first';
  end if;

  delete from public.clubs where owner_id = v_uid;

  update public.round_answer_owners
  set user_id = null, author_name_snapshot = 'Former member'
  where user_id = v_uid;

  delete from auth.users where id = v_uid;
end;
$$;

-- ---------------------------------------------------------------------------
-- Settings, reports and achievements helpers
-- ---------------------------------------------------------------------------
create or replace function public.report_content(
  p_target_type text,
  p_answer_id uuid,
  p_round_id uuid,
  p_reason text,
  p_details text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
  v_round uuid;
  v_club uuid;
  v_phase text;
begin
  if p_reason not in ('offensive', 'personal_info', 'harassment', 'other') then
    raise exception 'invalid_reason';
  end if;
  if char_length(coalesce(p_details, '')) > 300 then
    raise exception 'details_too_long';
  end if;
  perform public.rate_limit_take('report:' || v_uid::text, 20, 3600);

  if p_target_type = 'answer' then
    select a.round_id into v_round from public.round_answers a where a.id = p_answer_id;
  elsif p_target_type = 'question' then
    v_round := p_round_id;
  else
    raise exception 'invalid_target';
  end if;

  select g.club_id, r.phase into v_club, v_phase
  from public.game_rounds r join public.games g on g.id = r.game_id
  where r.id = v_round;

  if v_club is null or not public.is_club_member(v_club) then
    raise exception 'not_a_member';
  end if;
  if p_target_type = 'answer' and v_phase not in ('guessing', 'voting', 'revealing', 'completed') then
    raise exception 'not_visible_yet';
  end if;
  if p_target_type = 'answer' and public.owns_answer(p_answer_id) then
    raise exception 'cannot_report_own_answer';
  end if;

  insert into public.content_reports (reporter_id, target_type, answer_id, round_id, reason, details)
  values (
    v_uid, p_target_type,
    case when p_target_type = 'answer' then p_answer_id end,
    v_round, p_reason, nullif(btrim(coalesce(p_details, '')), '')
  )
  on conflict do nothing;
end;
$$;

-- ---------------------------------------------------------------------------
-- Explicit grants: the only RPCs signed-in users may call.
-- ---------------------------------------------------------------------------
grant execute on function
  public.create_club(text),
  public.rename_club(uuid, text),
  public.leave_club(uuid),
  public.remove_club_member(uuid, uuid),
  public.transfer_club_ownership(uuid, uuid),
  public.delete_club(uuid),
  public.rotate_club_invite(uuid, integer),
  public.revoke_club_invite(uuid),
  public.preview_club_invite(text),
  public.join_club_by_token(text),
  public.create_game(uuid, text, integer, text),
  public.join_game(uuid),
  public.update_game_settings(uuid, text, integer, text),
  public.set_ready(uuid, boolean),
  public.leave_game(uuid),
  public.cancel_game(uuid),
  public.start_game(uuid),
  public.submit_answer(uuid, text),
  public.submit_guesses(uuid, jsonb),
  public.submit_vote(uuid, uuid),
  public.advance_game(uuid, boolean),
  public.get_game_state(uuid),
  public.club_leaderboard(uuid, text),
  public.club_personality(uuid),
  public.club_vault(uuid, text, uuid, text, text, timestamptz, timestamptz, integer, integer),
  public.my_stats(),
  public.export_my_data(),
  public.delete_my_account(text),
  public.report_content(text, uuid, uuid, text, text)
to authenticated;

-- Internal helpers stay non-executable by clients.
revoke execute on function
  public._detach_member(uuid, uuid),
  public._pick_prompt(uuid, text, text),
  public._start_round(uuid),
  public._advance_round_if_ready(uuid, boolean),
  public._require_active_round(uuid, uuid),
  public._score_round(uuid),
  public._award_achievements(uuid),
  public.rate_limit_take(text, integer, integer),
  public.display_name_of(uuid),
  public.is_onboarded(uuid),
  public.phase_seconds(text, text),
  public.reveal_fallback_seconds(text),
  public.require_user()
from public, anon, authenticated;

-- Final privilege sweep: functions created by later migrations must not be callable
-- by anonymous visitors, and only the explicit list above is open to signed-in users.
revoke execute on all functions in schema public from public, anon;
