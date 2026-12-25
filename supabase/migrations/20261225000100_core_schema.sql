-- LORE CLUB — core schema.
-- All game-authoritative state lives here. The browser never writes game tables
-- directly; it calls the security-definer functions defined in later migrations.

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------------
-- Accounts
-- ---------------------------------------------------------------------------
create table public.profiles (
  id            uuid primary key references auth.users (id) on delete cascade,
  username      text unique check (username is null or username ~ '^[a-z0-9_]{3,20}$'),
  display_name  text check (display_name is null or char_length(display_name) between 1 and 40),
  avatar_key    text not null default 'violet'
                check (avatar_key in ('violet', 'lime', 'ember', 'sky', 'rose', 'teal', 'sand', 'slate')),
  onboarded_at  timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table public.user_settings (
  user_id              uuid primary key references public.profiles (id) on delete cascade,
  theme                text not null default 'dark' check (theme in ('dark', 'light', 'system')),
  sound_enabled        boolean not null default true,
  reduce_motion        boolean not null default false,
  time_capsule_opt_in  boolean not null default true,
  updated_at           timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Clubs and invitations
-- ---------------------------------------------------------------------------
create table public.clubs (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(name) between 2 and 40),
  owner_id    uuid not null references public.profiles (id) on delete cascade,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index clubs_owner_id_idx on public.clubs (owner_id);

create table public.club_members (
  club_id    uuid not null references public.clubs (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  role       text not null default 'member' check (role in ('owner', 'member')),
  joined_at  timestamptz not null default now(),
  primary key (club_id, user_id)
);
create index club_members_user_id_idx on public.club_members (user_id);

-- Only a SHA-256 hash of an invite token is stored. Raw tokens exist only in the
-- response of rotate_club_invite(). At most one live invite per club.
create table public.club_invites (
  id          uuid primary key default gen_random_uuid(),
  club_id     uuid not null references public.clubs (id) on delete cascade,
  token_hash  text not null unique check (char_length(token_hash) = 64),
  created_by  uuid references public.profiles (id) on delete set null,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  revoked_at  timestamptz
);
create unique index club_invites_one_live_idx on public.club_invites (club_id) where revoked_at is null;

-- ---------------------------------------------------------------------------
-- Question bank (static content, seeded from src/data/prompts/questions.json)
-- ---------------------------------------------------------------------------
create table public.prompts (
  id            text primary key check (id ~ '^[a-z]{2,4}-[0-9]{3}$'),
  category      text not null check (category in (
                  'funny', 'friendship', 'unexpected', 'chaos', 'hypothetical',
                  'childhood', 'personality', 'group_habits', 'embarrassing_light', 'what_would_you_do')),
  language      text not null check (language in ('en', 'hi-Latn')),
  body          text not null check (char_length(body) between 10 and 300),
  difficulty    smallint not null default 1 check (difficulty between 1 and 3),
  modes         text[] not null default array['classic', 'blitz'],
  suitable      boolean not null default true,
  is_active     boolean not null default true,
  tags          text[] not null default '{}',
  created_at    timestamptz not null default now()
);
create index prompts_category_idx on public.prompts (category) where is_active;

-- ---------------------------------------------------------------------------
-- Games
-- ---------------------------------------------------------------------------
create table public.games (
  id                uuid primary key default gen_random_uuid(),
  club_id           uuid not null references public.clubs (id) on delete cascade,
  created_by        uuid references public.profiles (id) on delete set null,
  mode              text not null check (mode in ('classic', 'blitz')),
  status            text not null default 'lobby' check (status in ('lobby', 'in_progress', 'completed', 'cancelled')),
  round_target      smallint not null check (round_target in (3, 5, 7)),
  category          text not null default 'any' check (category in (
                      'any', 'funny', 'friendship', 'unexpected', 'chaos', 'hypothetical',
                      'childhood', 'personality', 'group_habits', 'embarrassing_light', 'what_would_you_do')),
  current_round_no  smallint not null default 0,
  created_at        timestamptz not null default now(),
  started_at        timestamptz,
  completed_at      timestamptz,
  constraint blitz_is_three_rounds check (mode <> 'blitz' or round_target = 3)
);
create index games_club_created_idx on public.games (club_id, created_at desc);
create index games_created_by_idx on public.games (created_by);
create index games_completed_idx on public.games (club_id, completed_at desc) where status = 'completed';

create table public.game_players (
  game_id    uuid not null references public.games (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  ready      boolean not null default false,
  joined_at  timestamptz not null default now(),
  left_at    timestamptz,
  primary key (game_id, user_id)
);
create index game_players_user_id_idx on public.game_players (user_id);

create table public.game_rounds (
  id                 uuid primary key default gen_random_uuid(),
  game_id            uuid not null references public.games (id) on delete cascade,
  round_no           smallint not null check (round_no > 0),
  prompt_id          text not null references public.prompts (id),
  phase              text not null default 'answering'
                     check (phase in ('answering', 'guessing', 'voting', 'revealing', 'completed', 'void')),
  answer_deadline    timestamptz,
  guess_deadline     timestamptz,
  vote_deadline      timestamptz,
  created_at         timestamptz not null default now(),
  revealed_at        timestamptz,
  completed_at       timestamptz,
  unique (game_id, round_no)
);
create index game_rounds_game_idx on game_rounds (game_id);
create index game_rounds_prompt_idx on public.game_rounds (prompt_id);

-- Public anonymous answers. Rows are visible to club members only from the
-- guessing phase onward (see RLS); the author mapping lives in round_answer_owners.
create table public.round_answers (
  id          uuid primary key default gen_random_uuid(),
  round_id    uuid not null references public.game_rounds (id) on delete cascade,
  display_no  smallint,
  body        text not null check (char_length(btrim(body)) between 1 and 180),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (round_id, display_no)
);
create index round_answers_round_idx on public.round_answers (round_id);

-- Protected author mapping. Author snapshot preserves the name at answer time
-- so history remains readable after a member leaves.
create table public.round_answer_owners (
  answer_id              uuid primary key references public.round_answers (id) on delete cascade,
  round_id               uuid not null references public.game_rounds (id) on delete cascade,
  user_id                uuid references public.profiles (id) on delete set null,
  author_name_snapshot   text not null check (char_length(author_name_snapshot) between 1 and 60),
  unique (round_id, user_id)
);
create index round_answer_owners_user_idx on public.round_answer_owners (user_id);

create table public.round_guesses (
  round_id             uuid not null references public.game_rounds (id) on delete cascade,
  guesser_id           uuid not null references public.profiles (id) on delete cascade,
  answer_id            uuid not null references public.round_answers (id) on delete cascade,
  suspected_author_id  uuid not null references public.profiles (id) on delete cascade,
  created_at           timestamptz not null default now(),
  primary key (round_id, guesser_id, answer_id),
  unique (round_id, guesser_id, suspected_author_id),
  check (guesser_id <> suspected_author_id)
);
create index round_guesses_answer_idx on public.round_guesses (answer_id);
create index round_guesses_guesser_idx on public.round_guesses (guesser_id);

create table public.round_votes (
  round_id    uuid not null references public.game_rounds (id) on delete cascade,
  voter_id    uuid not null references public.profiles (id) on delete cascade,
  answer_id   uuid not null references public.round_answers (id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (round_id, voter_id)
);
create index round_votes_answer_idx on public.round_votes (answer_id);

-- Per-round scoring record. Written only by the scoring function.
create table public.round_scores (
  round_id         uuid not null references public.game_rounds (id) on delete cascade,
  user_id          uuid not null references public.profiles (id) on delete cascade,
  detective_points smallint not null default 0 check (detective_points >= 0),
  fooled_points    smallint not null default 0 check (fooled_points >= 0),
  mystery_points   smallint not null default 0 check (mystery_points >= 0),
  vote_points      smallint not null default 0 check (vote_points >= 0),
  perfect_points   smallint not null default 0 check (perfect_points >= 0),
  total_points     smallint generated always as
                   (detective_points + fooled_points + mystery_points + vote_points + perfect_points) stored,
  guesses_made     smallint not null default 0,
  correct_guesses  smallint not null default 0,
  fooled_others    smallint not null default 0,
  votes_won        smallint not null default 0,
  primary key (round_id, user_id)
);
create index round_scores_user_idx on public.round_scores (user_id);

-- ---------------------------------------------------------------------------
-- Achievements, reports, rate limiting
-- ---------------------------------------------------------------------------
create table public.achievements (
  code         text primary key,
  name         text not null,
  description  text not null,
  sort_order   smallint not null default 0
);

create table public.user_achievements (
  user_id          uuid not null references public.profiles (id) on delete cascade,
  achievement_code text not null references public.achievements (code) on delete cascade,
  awarded_game_id  uuid references public.games (id) on delete set null,
  awarded_at       timestamptz not null default now(),
  primary key (user_id, achievement_code)
);

create table public.content_reports (
  id           uuid primary key default gen_random_uuid(),
  reporter_id  uuid not null references public.profiles (id) on delete cascade,
  target_type  text not null check (target_type in ('answer', 'question')),
  answer_id    uuid references public.round_answers (id) on delete set null,
  round_id     uuid references public.game_rounds (id) on delete set null,
  reason       text not null check (reason in ('offensive', 'personal_info', 'harassment', 'other')),
  details      text check (details is null or char_length(details) <= 300),
  status       text not null default 'open' check (status in ('open', 'reviewed', 'dismissed', 'actioned')),
  created_at   timestamptz not null default now(),
  check ((target_type = 'answer' and answer_id is not null) or (target_type = 'question' and round_id is not null)),
  unique (reporter_id, target_type, answer_id, round_id)
);
create index content_reports_status_idx on public.content_reports (status, created_at);

create table public.rate_limits (
  bucket        text primary key,
  window_start  timestamptz not null,
  hits          integer not null default 0
);

-- ---------------------------------------------------------------------------
-- Timestamps
-- ---------------------------------------------------------------------------
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();
create trigger clubs_touch before update on public.clubs
  for each row execute function public.touch_updated_at();
create trigger user_settings_touch before update on public.user_settings
  for each row execute function public.touch_updated_at();
create trigger round_answers_touch before update on public.round_answers
  for each row execute function public.touch_updated_at();

-- Every new auth user gets a profile row (username chosen during onboarding).
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id) values (new.id)
  on conflict (id) do nothing;
  insert into public.user_settings (user_id) values (new.id)
  on conflict (user_id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();
