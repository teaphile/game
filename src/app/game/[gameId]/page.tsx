"use client";

import Link from "next/link";
import { use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Avatar, Button, Card, Field, Loading, Notice, inputClass } from "@/components/ui";
import { RequireReady } from "@/components/navigation/require-ready";
import { ANSWER_MAX, CATEGORY_OPTIONS, MODE_OPTIONS } from "@/lib/constants";
import { getBrowserClient } from "@/lib/supabase/browser";
import { friendlyError } from "@/lib/errors";
import { assignmentProblems, availableAuthorsFor, isCompleteAssignment, type Assignment } from "@/lib/game/assignments";
import { formatCountdown, remainingSeconds, serverClockOffsetMs } from "@/lib/game/timer";
import type { GameState } from "@/lib/game/types";
import { answerSchema } from "@/lib/validation/schemas";

const POLL_MS = 2000;

export default function GamePage({ params }: { params: Promise<{ gameId: string }> }) {
  const { gameId } = use(params);
  return <RequireReady>{({ user }) => <GameRoom gameId={gameId} userId={user.id} />}</RequireReady>;
}

function GameRoom({ gameId, userId }: { gameId: string; userId: string }) {
  const router = useRouter();
  const supabase = getBrowserClient();
  const [state, setState] = useState<GameState | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [clock, setClock] = useState(() => Date.now());
  const [offset, setOffset] = useState(0);
  const advancedRef = useRef<string | null>(null);

  const refresh = useCallback(async () => {
    const { data, error: err } = await supabase.rpc("get_game_state", { p_game_id: gameId });
    if (err) {
      setError(friendlyError(err, "We could not load this game."));
      setState((prev) => (prev === undefined ? null : prev));
      return;
    }
    const next = data as GameState | null;
    if (next?.round?.server_now) setOffset(serverClockOffsetMs(next.round.server_now, Date.now()));
    setError(null);
    setState(next);
  }, [gameId, supabase]);

  useEffect(() => {
    const first = window.setTimeout(refresh, 0);
    const poll = window.setInterval(refresh, POLL_MS);
    const tick = window.setInterval(() => setClock(Date.now()), 500);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(poll);
      window.clearInterval(tick);
    };
  }, [refresh]);

  const round = state?.round ?? null;
  const remaining = round ? remainingSeconds(round.deadline, offset, clock) : null;

  // When a timer runs out, ask the server to move the round on. The server decides
  // whether that is allowed, so duplicate or early calls are harmless.
  useEffect(() => {
    if (!round || remaining === null || remaining > 0) return;
    if (!["answering", "guessing", "voting", "revealing"].includes(round.phase)) return;
    const key = `${round.id}:${round.phase}`;
    if (advancedRef.current === key) return;
    advancedRef.current = key;
    supabase.rpc("advance_game", { p_round_id: round.id, p_force: false }).then(() => refresh());
  }, [round, remaining, refresh, supabase]);

  async function call(name: string, args: Record<string, unknown>, onOk?: (data: unknown) => void) {
    setBusy(true);
    setError(null);
    const { data, error: err } = await supabase.rpc(name, args);
    setBusy(false);
    if (err) {
      setError(friendlyError(err));
      refresh();
      return;
    }
    onOk?.(data);
    refresh();
  }

  if (state === undefined) return <Loading />;
  if (state === null) return <Notice tone="error">This game is not available to you.</Notice>;

  const { game, players, viewer } = state;
  const me = players.find((p) => p.user_id === userId);
  const mePlaying = !!me?.active;
  const maybeJoinable = game.status === "lobby" && !viewer.is_player;

  return (
    <div className="space-y-5 py-4">
      <div className="flex items-center justify-between">
        <Link href={`/clubs/${game.club_id}`} className="text-sm text-white/60 underline">← Club</Link>
        <span className="rounded-full bg-violet/25 px-3 py-1 text-sm font-semibold capitalize">{game.mode} · {game.status.replace("_", " ")}</span>
      </div>
      {error && <Notice tone="error">{error}</Notice>}

      {game.status === "lobby" && (
        <Lobby state={state} userId={userId} busy={busy} onCall={call} joinable={maybeJoinable} />
      )}

      {round && game.status === "in_progress" && (
        <Card className="space-y-2">
          <p className="text-sm text-white/60">Round {round.round_no} of {game.round_target} · {CATEGORY_OPTIONS.find((c) => c.value === round.prompt_category)?.label ?? round.prompt_category}</p>
          <p className="font-display text-2xl font-bold leading-snug">{round.prompt}</p>
          <div className="flex items-center justify-between text-sm">
            <span className="text-white/60 capitalize">{round.phase === "answering" ? "Write your answer" : round.phase}</span>
            <span aria-live="polite" className="font-mono text-lg text-lime">{formatCountdown(remaining)}</span>
          </div>
        </Card>
      )}

      {round && game.status === "in_progress" && mePlaying && round.phase === "answering" && (
        <AnswerForm key={round.id} roundId={round.id} existing={round.my_answer?.body ?? null} busy={busy} onCall={call} />
      )}
      {round && game.status === "in_progress" && !mePlaying && round.phase === "answering" && (
        <Notice tone="info">You are watching this game. You will join from the next round.</Notice>
      )}

      {round && game.status === "in_progress" && round.phase === "answering" && (
        <p className="text-sm text-white/60">{round.submitted_user_ids.length} of {round.answer_count || players.filter((p) => p.active).length} players have answered.</p>
      )}

      {state.round && round?.phase === "guessing" && mePlaying && (
        <GuessForm state={state} userId={userId} busy={busy} onCall={call} />
      )}

      {round?.phase === "voting" && mePlaying && (
        <VoteForm state={state} busy={busy} onCall={call} />
      )}

      {round?.phase === "revealing" && state.reveal && (
        <RevealView state={state} onCall={call} />
      )}

      {game.status === "completed" && (
        <Card className="space-y-3">
          <h2 className="font-display text-2xl font-bold">Final scores</h2>
          <ol className="space-y-2">
            {state.totals.map((t, i) => (
              <li key={t.user_id} className="flex justify-between rounded-xl bg-ink/60 px-3 py-2">
                <span>{i + 1}. {t.username}</span><span className="font-bold">{t.total}</span>
              </li>
            ))}
          </ol>
          <Button className="w-full" onClick={() => router.push(`/clubs/${game.club_id}`)}>Back to club</Button>
        </Card>
      )}

      {game.status === "cancelled" && <Notice tone="info">This game was cancelled.</Notice>}
      {round?.phase === "void" && <Notice tone="info">This round could not be scored, so it was skipped.</Notice>}
      {!mePlaying && !maybeJoinable && game.status === "lobby" && <Notice tone="info">You have left this lobby.</Notice>}
      {game.status === "in_progress" && !round && <Loading label="Preparing the round…" />}
    </div>
  );
}

function Lobby({ state, userId, busy, onCall, joinable }: {
  state: GameState; userId: string; busy: boolean; onCall: (n: string, a: Record<string, unknown>, ok?: (d: unknown) => void) => void; joinable: boolean;
}) {
  const { game, players, can_start } = state;
  const me = players.find((p) => p.user_id === userId);
  const [mode, setMode] = useState<string>(game.mode);
  const [rounds, setRounds] = useState<number>(game.round_target);
  const [category, setCategory] = useState<string>(game.category);
  const readyCount = players.filter((p) => p.ready).length;

  return (
    <div className="space-y-4">
      <Card className="space-y-3">
        <h2 className="font-display text-xl font-bold">Lobby · {players.length}/8 players</h2>
        <p className="text-sm text-white/60">Need at least 3 players. Everyone taps Ready, then the host starts.</p>
        <ul className="space-y-2">
          {players.map((p) => (
            <li key={p.user_id} className="flex items-center gap-3">
              <Avatar name={p.display_name} avatarKey={p.avatar_key} />
              <span className="flex-1 truncate">{p.display_name}{p.is_me ? " (you)" : ""}{p.is_host ? " · host" : ""}</span>
              <span className={`text-sm ${p.ready ? "text-lime" : "text-white/50"}`}>{p.ready ? "Ready" : "Waiting"}</span>
            </li>
          ))}
        </ul>
        <p className="text-sm text-white/60">{readyCount} of {players.length} ready</p>
        {joinable && <Button className="w-full" disabled={busy} onClick={() => onCall("join_game", { p_game_id: game.id })}>Join game</Button>}
        {me && (
          <Button className="w-full" variant={me.ready ? "ghost" : "primary"} disabled={busy} onClick={() => onCall("set_ready", { p_game_id: game.id, p_ready: !me.ready })}>
            {me.ready ? "Not ready" : "I’m ready"}
          </Button>
        )}
      </Card>

      {game.is_host && (
        <Card className="space-y-3">
          <h2 className="font-display text-xl font-bold">Host settings</h2>
          <div className="grid grid-cols-2 gap-2">
            {MODE_OPTIONS.map((m) => (
              <label key={m.value} className={`cursor-pointer rounded-xl border p-2 text-center ${mode === m.value ? "border-lime" : "border-line"}`}>
                <input type="radio" className="sr-only" name="lobbymode" checked={mode === m.value} onChange={() => { setMode(m.value); if (m.value === "blitz") setRounds(3); }} />
                {m.label}
              </label>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Rounds">
              <select className={inputClass} disabled={mode === "blitz"} value={mode === "blitz" ? 3 : rounds} onChange={(e) => setRounds(Number(e.target.value))}>
                {[3, 5, 7].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </Field>
            <Field label="Category">
              <select className={inputClass} value={category} onChange={(e) => setCategory(e.target.value)}>
                {CATEGORY_OPTIONS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
            </Field>
          </div>
          <Button variant="ghost" className="w-full" disabled={busy} onClick={() => onCall("update_game_settings", { p_game_id: game.id, p_mode: mode, p_rounds: mode === "blitz" ? 3 : rounds, p_category: category })}>Save settings</Button>
          <Button className="w-full" disabled={busy || !can_start} onClick={() => onCall("start_game", { p_game_id: game.id })}>
            {can_start ? "Start game" : "Waiting for players to be ready"}
          </Button>
          <Button variant="ghost" className="w-full" disabled={busy} onClick={() => { if (window.confirm("Cancel this lobby for everyone?")) onCall("cancel_game", { p_game_id: game.id }); }}>Cancel game</Button>
        </Card>
      )}

      {me && !game.is_host && (
        <Button variant="ghost" className="w-full" disabled={busy} onClick={() => onCall("leave_game", { p_game_id: game.id })}>Leave lobby</Button>
      )}
    </div>
  );
}

function AnswerForm({ roundId, existing, busy, onCall }: {
  roundId: string; existing: string | null; busy: boolean; onCall: (n: string, a: Record<string, unknown>) => void;
}) {
  const [body, setBody] = useState(existing ?? "");
  const [localError, setLocalError] = useState<string | null>(null);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = answerSchema.safeParse(body);
    if (!parsed.success) return setLocalError(parsed.error.issues[0]?.message ?? "Check your answer.");
    setLocalError(null);
    onCall("submit_answer", { p_round_id: roundId, p_body: parsed.data });
  }

  return (
    <Card>
      <form onSubmit={submit} className="space-y-3" noValidate>
        <Field label={existing ? "Your answer (you can still edit it)" : "Your answer"}>
          <textarea className={`${inputClass} min-h-28 py-3`} value={body} maxLength={ANSWER_MAX} onChange={(e) => setBody(e.target.value)} />
        </Field>
        <p className="text-right text-xs text-white/50">{body.length}/{ANSWER_MAX}</p>
        {localError && <Notice tone="error">{localError}</Notice>}
        <Button type="submit" className="w-full" disabled={busy}>{existing ? "Update answer" : "Submit answer"}</Button>
      </form>
    </Card>
  );
}

function GuessForm({ state, userId, busy, onCall }: {
  state: GameState; userId: string; busy: boolean; onCall: (n: string, a: Record<string, unknown>) => void;
}) {
  const round = state.round!;
  const others = useMemo(() => state.answers.filter((a) => !a.is_mine), [state.answers]);
  const candidateIds = useMemo(() => state.candidates.map((c) => c.user_id).filter((id) => id !== userId), [state.candidates, userId]);
  const [assignments, setAssignments] = useState<Assignment[]>(() =>
    others.map((a) => ({ answerId: a.id, authorId: state.my_guesses.find((g) => g.answer_id === a.id)?.author_id ?? null })),
  );
  const [localError, setLocalError] = useState<string | null>(null);
  const alreadySent = round.my_guess_count > 0;
  const nameOf = (id: string) => state.candidates.find((c) => c.user_id === id)?.display_name ?? "Player";

  function submit() {
    const problems = assignmentProblems(assignments);
    if (!isCompleteAssignment(assignments)) return setLocalError(problems[0] ?? "Match every answer first.");
    setLocalError(null);
    onCall("submit_guesses", {
      p_round_id: round.id,
      p_guesses: assignments.map((a) => ({ answer_id: a.answerId, author_id: a.authorId })),
    });
  }

  return (
    <Card className="space-y-4">
      <h2 className="font-display text-xl font-bold">Who wrote which answer?</h2>
      <p className="text-sm text-white/60">Pick a different player for each anonymous answer.</p>
      {others.map((a) => {
        const current = assignments.find((x) => x.answerId === a.id)?.authorId ?? "";
        const options = availableAuthorsFor(a.id, assignments, candidateIds);
        return (
          <div key={a.id} className="space-y-2 rounded-xl bg-ink/60 p-3">
            <p>“{a.body}”</p>
            <select
              aria-label={`Author of answer ${a.display_no ?? ""}`}
              className={inputClass}
              value={current}
              onChange={(e) => setAssignments((prev) => prev.map((x) => (x.answerId === a.id ? { ...x, authorId: e.target.value || null } : x)))}
            >
              <option value="">Choose a player</option>
              {[...new Set([...options, ...(current ? [current] : [])])].map((id) => (
                <option key={id} value={id}>{nameOf(id)}</option>
              ))}
            </select>
          </div>
        );
      })}
      {localError && <Notice tone="error">{localError}</Notice>}
      <Button className="w-full" disabled={busy} onClick={submit}>{alreadySent ? "Update guesses" : "Lock in guesses"}</Button>
    </Card>
  );
}

function VoteForm({ state, busy, onCall }: {
  state: GameState; busy: boolean; onCall: (n: string, a: Record<string, unknown>) => void;
}) {
  const round = state.round!;
  const voteable = state.answers.filter((a) => !a.is_mine);
  return (
    <Card className="space-y-3">
      <h2 className="font-display text-xl font-bold">Vote for the best answer</h2>
      <p className="text-sm text-white/60">You cannot vote for your own answer.</p>
      {voteable.map((a) => {
        const picked = round.my_vote_answer_id === a.id;
        return (
          <button
            key={a.id}
            type="button"
            disabled={busy}
            aria-pressed={picked}
            onClick={() => onCall("submit_vote", { p_round_id: round.id, p_answer_id: a.id })}
            className={`w-full rounded-xl border p-3 text-left ${picked ? "border-lime bg-lime/10" : "border-line hover:border-violet"}`}
          >
            “{a.body}”
          </button>
        );
      })}
      {round.my_vote_answer_id && <Notice tone="success">Vote saved. You can change it until voting closes.</Notice>}
    </Card>
  );
}

function RevealView({ state, onCall }: {
  state: GameState; onCall: (n: string, a: Record<string, unknown>) => void;
}) {
  const reveal = state.reveal!;
  const round = state.round!;
  const [reported, setReported] = useState<string | null>(null);

  async function report(answerId: string) {
    const reason = window.prompt("Why are you reporting this answer? (offensive, personal_info, harassment, other)", "offensive");
    if (!reason) return;
    onCall("report_content", { p_target_type: "answer", p_answer_id: answerId, p_round_id: round.id, p_reason: reason.trim(), p_details: null });
    setReported(answerId);
  }

  return (
    <div className="space-y-4">
      <Card className="space-y-3">
        <h2 className="font-display text-xl font-bold">Reveal</h2>
        <ul className="space-y-3">
          {reveal.answers.map((a) => (
            <li key={a.id} className="rounded-xl bg-ink/60 p-3">
              <p>“{a.body}”</p>
              <p className="mt-2 text-sm text-white/70">Written by <strong className="text-lime">{a.author.name}</strong> · {a.votes} votes</p>
              {a.identified_by.length > 0 && <p className="text-xs text-white/55">Spotted by {a.identified_by.join(", ")}</p>}
              {a.fooled.length > 0 && <p className="text-xs text-white/55">Fooled: {a.fooled.join(", ")}</p>}
              {a.author.user_id && (
                <button type="button" className="mt-2 text-xs text-white/50 underline" onClick={() => report(a.id)} disabled={reported === a.id}>
                  {reported === a.id ? "Reported. Thanks." : "Report this answer"}
                </button>
              )}
            </li>
          ))}
        </ul>
      </Card>
      <Card className="space-y-2">
        <h3 className="font-bold">Round scores</h3>
        <ul className="space-y-1 text-sm">
          {reveal.scores.map((s) => (
            <li key={s.user_id} className="flex justify-between"><span>{s.username}</span><span>+{s.total}</span></li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
