// Shape of the JSON returned by public.get_game_state(). The database enforces
// anonymity: authors and guesses only appear in the phases that allow them.
export type Phase = "answering" | "guessing" | "voting" | "revealing" | "completed" | "void";
export type GameStatus = "lobby" | "in_progress" | "completed" | "cancelled";

export interface PlayerView {
  user_id: string;
  username: string | null;
  display_name: string;
  avatar_key: string;
  ready: boolean;
  active: boolean;
  is_host: boolean;
  is_me: boolean;
}

export interface AnswerView {
  id: string;
  display_no: number | null;
  body: string;
  is_mine: boolean;
}

export interface CandidateView {
  user_id: string;
  username: string;
  display_name: string;
  avatar_key: string;
}

export interface RevealAnswer {
  id: string;
  display_no: number | null;
  body: string;
  author: { user_id: string | null; name: string; username: string | null; avatar_key: string | null };
  votes: number;
  identified_by: string[];
  fooled: string[];
}

export interface RevealGuess {
  answer_id: string;
  guesser: string;
  suspected: string;
  correct: boolean;
}

export interface RoundScore {
  user_id: string;
  username: string;
  detective: number;
  fooled: number;
  mystery: number;
  vote: number;
  perfect: number;
  total: number;
  correct_guesses: number;
  guesses_made: number;
}

export interface GameState {
  game: {
    id: string;
    club_id: string;
    mode: "classic" | "blitz";
    status: GameStatus;
    round_target: number;
    category: string;
    current_round_no: number;
    created_by: string | null;
    created_at: string;
    completed_at: string | null;
    is_host: boolean;
  };
  viewer: { user_id: string; is_player: boolean };
  players: PlayerView[];
  can_start: boolean;
  round: null | {
    id: string;
    round_no: number;
    phase: Phase;
    prompt: string;
    prompt_category: string;
    deadline: string | null;
    server_now: string;
    answer_count: number;
    submitted_user_ids: string[];
    my_answer: { id: string; body: string } | null;
    my_vote_answer_id: string | null;
    my_guess_count: number;
    expected_guess_count: number;
  };
  answers: AnswerView[];
  candidates: CandidateView[];
  my_guesses: { answer_id: string; author_id: string }[];
  reveal: null | { answers: RevealAnswer[]; guesses: RevealGuess[]; scores: RoundScore[] };
  totals: { user_id: string; username: string; total: number }[];
  history: { round_no: number; phase: Phase; prompt: string; completed_at: string | null }[];
}
