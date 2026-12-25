// Maps database error codes (raised by LORE CLUB's SQL functions) to player-facing text.
const MESSAGES: Record<string, string> = {
  not_authenticated: "Your session has ended. Please log in again.",
  onboarding_required: "Finish setting up your profile first.",
  invalid_club_name: "Club names need 2–40 characters.",
  club_limit_reached: "You have reached the limit of clubs you can own.",
  not_a_member: "You are not a member of this club.",
  owner_only: "Only the club owner can do that.",
  cannot_remove_self: "You cannot remove yourself from the club.",
  target_not_member: "That person is not in this club.",
  transfer_ownership_first: "Transfer ownership to another member before leaving.",
  game_in_progress: "End the running game before deleting the club.",
  invite_invalid: "This invitation link is invalid or has expired.",
  club_full: "This club is full.",
  rate_limited: "You are going a little fast. Wait a moment and try again.",
  active_game_exists: "This club already has a game open. Join it instead.",
  invalid_mode: "Choose Classic or Blitz.",
  invalid_round_count: "Choose 3, 5 or 7 rounds (Blitz is always 3).",
  invalid_category: "That category is not available.",
  game_not_found: "This game is not available to you.",
  game_closed: "This game has already finished.",
  game_already_started: "This game has already started.",
  game_full: "This game already has 8 players.",
  not_in_lobby: "This game has already started.",
  host_only: "Only the host can do that.",
  need_three_players: "You need at least three players to start.",
  too_many_players: "Games allow up to eight players.",
  players_not_ready: "Everyone needs to tap Ready before the host starts.",
  not_a_player: "You are not part of this game.",
  not_active_player: "You are not an active player in this game.",
  round_not_current: "This round has already moved on. Refreshing…",
  round_not_found: "This round no longer exists.",
  wrong_phase: "This step is not open right now. Refreshing…",
  answer_window_closed: "Time is up for answers. The round is moving on.",
  guess_window_closed: "Time is up for guessing. The round is moving on.",
  vote_window_closed: "Time is up for voting. The round is moving on.",
  invalid_answer_length: "Answers need 1–180 characters.",
  invalid_answer: "That answer is not part of this round.",
  incomplete_guesses: "Match every anonymous answer to a different player before submitting.",
  invalid_guesses: "Each answer needs a different author, and you cannot pick yourself.",
  cannot_vote_own_answer: "You cannot vote for your own answer.",
  invalid_reason: "Choose a reason for the report.",
  details_too_long: "Keep report details under 300 characters.",
  not_visible_yet: "This answer is not visible yet.",
  cannot_report_own_answer: "You cannot report your own answer.",
  confirmation_required: "Type DELETE to confirm.",
  leave_active_game_first: "Finish or leave your active game before deleting your account.",
  no_prompts_available: "No questions are available for these settings. Try another category.",
  invalid_target: "That person cannot be chosen for this step.",
};

export function friendlyError(error: unknown, fallback = "Something went wrong. Please try again."): string {
  const raw = typeof error === "string" ? error : (error as { message?: string } | null)?.message ?? "";
  // Longest codes first so "invalid_answer_length" wins over "invalid_answer".
  const codes = Object.keys(MESSAGES).sort((a, b) => b.length - a.length);
  for (const code of codes) {
    if (raw.includes(code)) return MESSAGES[code] as string;
  }
  if (/duplicate key|profiles_username_key|unique/i.test(raw) && /username/i.test(raw)) {
    return "That username is taken. Try another.";
  }
  if (/fetch|network|Failed to/i.test(raw)) {
    return "You appear to be offline. Your change was not saved. Reconnect and try again.";
  }
  return fallback;
}
