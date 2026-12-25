"use client";

import Link from "next/link";
import { use, useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { Avatar, Button, Card, Field, Loading, Notice, inputClass } from "@/components/ui";
import { RequireReady } from "@/components/navigation/require-ready";
import { CATEGORY_OPTIONS, MODE_OPTIONS } from "@/lib/constants";
import { getBrowserClient } from "@/lib/supabase/browser";
import { friendlyError } from "@/lib/errors";
import { gameSettingsSchema } from "@/lib/validation/schemas";
import { dailyPromptFor } from "@/lib/game/daily-prompt";

interface Club { id: string; name: string; owner_id: string }
interface Member { user_id: string; role: string; username: string | null; display_name: string | null; avatar_key: string }
interface GameRow { id: string; mode: string; status: string; round_target: number; category: string; created_at: string }
interface LeaderRow { user_id: string; username: string; display_name: string; avatar_key: string; total_points: number; rounds_played: number; game_wins: number; detective_accuracy: number | null; bluff_points: number; votes_won: number }
interface VaultRow { answer_id: string; body: string; author_name: string; round_no: number; mode: string; prompt: string; category: string; completed_at: string; votes: number }

export default function ClubPage({ params }: { params: Promise<{ clubId: string }> }) {
  const { clubId } = use(params);
  return <RequireReady>{({ user }) => <ClubView clubId={clubId} userId={user.id} />}</RequireReady>;
}

function ClubView({ clubId, userId }: { clubId: string; userId: string }) {
  const router = useRouter();
  const supabase = getBrowserClient();
  const [club, setClub] = useState<Club | null | undefined>(undefined);
  const [members, setMembers] = useState<Member[]>([]);
  const [games, setGames] = useState<GameRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [period, setPeriod] = useState<"week" | "month" | "all">("all");
  const [leaders, setLeaders] = useState<LeaderRow[]>([]);
  const [personality, setPersonality] = useState<{ label: string; username: string; detail: string }[]>([]);
  const [vault, setVault] = useState<VaultRow[]>([]);
  const [search, setSearch] = useState("");
  const [mode, setMode] = useState("classic");
  const [rounds, setRounds] = useState(5);
  const [category, setCategory] = useState("any");

  const isOwner = club?.owner_id === userId;

  const load = useCallback(async () => {
    const [{ data: c, error: ce }, { data: m }, { data: g }] = await Promise.all([
      supabase.from("clubs").select("id, name, owner_id").eq("id", clubId).maybeSingle(),
      supabase.from("club_members").select("user_id, role").eq("club_id", clubId),
      supabase.from("games").select("id, mode, status, round_target, category, created_at").eq("club_id", clubId).order("created_at", { ascending: false }).limit(8),
    ]);
    if (ce) setError(friendlyError(ce));
    setClub((c as Club | null) ?? null);
    const ids = ((m ?? []) as { user_id: string }[]).map((x) => x.user_id);
    type ProfileRow = { id: string; username: string | null; display_name: string | null; avatar_key: string };
    const profiles: ProfileRow[] = ids.length
      ? ((await supabase.from("profiles").select("id, username, display_name, avatar_key").in("id", ids)).data as ProfileRow[] | null) ?? []
      : [];
    const byId = new Map(profiles.map((p) => [p.id, p]));
    const memberRows = (m ?? []) as { user_id: string; role: string }[];
    setMembers(
      memberRows.map((row) => {
        const p = byId.get(row.user_id);
        return { user_id: row.user_id, role: row.role, username: p?.username ?? null, display_name: p?.display_name ?? null, avatar_key: p?.avatar_key ?? "violet" };
      }),
    );
    setGames((g as GameRow[]) ?? []);
  }, [clubId, supabase]);

  const loadStats = useCallback(async () => {
    const [{ data: l }, { data: p }, { data: v }] = await Promise.all([
      supabase.rpc("club_leaderboard", { p_club_id: clubId, p_period: period }),
      supabase.rpc("club_personality", { p_club_id: clubId }),
      supabase.rpc("club_vault", { p_club_id: clubId, p_sort: "recent", p_search: search || null, p_limit: 20, p_offset: 0 }),
    ]);
    setLeaders((l as LeaderRow[]) ?? []);
    setPersonality((p as typeof personality) ?? []);
    setVault((v as VaultRow[]) ?? []);
  }, [clubId, period, search, supabase]);

  useEffect(() => {
    const t = window.setTimeout(load, 0);
    return () => window.clearTimeout(t);
  }, [load]);
  useEffect(() => {
    const t = window.setTimeout(loadStats, 0);
    return () => window.clearTimeout(t);
  }, [loadStats]);

  async function run<T>(fn: () => PromiseLike<{ data: T; error: unknown }>, onOk?: (data: T) => void | Promise<void>) {
    setError(null);
    setNotice(null);
    const { data, error: err } = await fn();
    if (err) return setError(friendlyError(err));
    await onOk?.(data);
  }

  async function startGame(e: React.FormEvent) {
    e.preventDefault();
    const parsed = gameSettingsSchema.safeParse({ mode, rounds: mode === "blitz" ? 3 : rounds, category });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Check the settings.");
    await run(
      () => supabase.rpc("create_game", { p_club_id: clubId, p_mode: parsed.data.mode, p_rounds: parsed.data.rounds, p_category: parsed.data.category }),
      (gameId) => router.push(`/game/${gameId as string}`),
    );
  }

  if (club === undefined) return <Loading />;
  if (club === null) return <Notice tone="error">This club is not available to you.</Notice>;

  const todayPrompt = dailyPromptFor(clubId);

  return (
    <div className="space-y-6 py-4">
      <div>
        <Link href="/clubs" className="text-sm text-white/60 underline">← All clubs</Link>
        <h1 className="mt-2 font-display text-3xl font-extrabold">{club.name}</h1>
        <p className="text-white/60">{members.length} members{isOwner ? " · you own this club" : ""}</p>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {notice && <Notice tone="success">{notice}</Notice>}

      <Card className="space-y-4">
        <h2 className="font-display text-xl font-bold">Start a game</h2>
        <form onSubmit={startGame} className="space-y-4" noValidate>
          <fieldset className="grid grid-cols-2 gap-2">
            <legend className="sr-only">Mode</legend>
            {MODE_OPTIONS.map((m) => (
              <label key={m.value} className={`cursor-pointer rounded-xl border p-3 ${mode === m.value ? "border-lime bg-lime/10" : "border-line"}`}>
                <input type="radio" className="sr-only" name="mode" value={m.value} checked={mode === m.value} onChange={() => setMode(m.value)} />
                <span className="block font-bold">{m.label}</span>
                <span className="text-xs text-white/60">{m.blurb}</span>
              </label>
            ))}
          </fieldset>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Rounds">
              <select className={inputClass} value={mode === "blitz" ? 3 : rounds} disabled={mode === "blitz"} onChange={(e) => setRounds(Number(e.target.value))}>
                {[3, 5, 7].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </Field>
            <Field label="Category">
              <select className={inputClass} value={category} onChange={(e) => setCategory(e.target.value)}>
                {CATEGORY_OPTIONS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
            </Field>
          </div>
          <Button type="submit" className="w-full">Open lobby</Button>
        </form>
        <p className="text-sm text-white/60">
          Today’s club prompt preview: <span className="text-white/85">{todayPrompt.body}</span>
        </p>
      </Card>

      <Card className="space-y-3">
        <h2 className="font-display text-xl font-bold">Members</h2>
        <ul className="divide-y divide-line">
          {members.map((m) => (
            <li key={m.user_id} className="flex items-center gap-3 py-3">
              <Avatar name={m.display_name ?? m.username ?? "?"} avatarKey={m.avatar_key} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">{m.display_name ?? "Player"} {m.user_id === userId && <span className="text-white/50">(you)</span>}</p>
                <p className="truncate text-sm text-white/55">@{m.username ?? "unknown"} · {m.role}</p>
              </div>
              {isOwner && m.user_id !== userId && (
                <div className="flex gap-2">
                  <Button variant="ghost" className="min-h-10 px-3 text-sm" onClick={() => run(() => supabase.rpc("transfer_club_ownership", { p_club_id: clubId, p_user: m.user_id }), load)}>Make owner</Button>
                  <Button variant="ghost" className="min-h-10 px-3 text-sm" onClick={() => run(() => supabase.rpc("remove_club_member", { p_club_id: clubId, p_user: m.user_id }), load)}>Remove</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </Card>

      {isOwner && (
        <Card className="space-y-3">
          <h2 className="font-display text-xl font-bold">Invite friends</h2>
          <p className="text-sm text-white/65">Links expire after 7 days. Creating a new link revokes the previous one.</p>
          <Button variant="ghost" className="w-full" onClick={() => run(() => supabase.rpc("rotate_club_invite", { p_club_id: clubId, p_days: 7 }), (d) => {
            const token = (d as { token: string }).token;
            setInviteUrl(`${window.location.origin}/join/${token}`);
          })}>Create invite link</Button>
          {inviteUrl && (
            <div className="space-y-2">
              <input readOnly className={inputClass} value={inviteUrl} onFocus={(e) => e.currentTarget.select()} aria-label="Invite link" />
              <p className="text-xs text-white/50">Copy it now. We only store a hash, so it cannot be shown again.</p>
            </div>
          )}
          <Button variant="ghost" className="w-full" onClick={() => run(() => supabase.rpc("revoke_club_invite", { p_club_id: clubId }), () => { setInviteUrl(null); setNotice("Invite link revoked."); })}>Revoke invite link</Button>
        </Card>
      )}

      <Card className="space-y-3">
        <h2 className="font-display text-xl font-bold">Games</h2>
        {games.length === 0 && <p className="text-white/60">No games yet.</p>}
        <ul className="space-y-2">
          {games.map((g) => (
            <li key={g.id}>
              <Link href={`/game/${g.id}`} className="flex items-center justify-between rounded-xl border border-line px-3 py-3 hover:border-violet">
                <span className="capitalize">{g.mode} · {g.round_target} rounds</span>
                <span className="text-sm text-white/60 capitalize">{g.status.replace("_", " ")}</span>
              </Link>
            </li>
          ))}
        </ul>
      </Card>

      <Card className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-display text-xl font-bold">Leaderboard</h2>
          <select aria-label="Period" className="min-h-10 rounded-lg border border-line bg-ink px-2" value={period} onChange={(e) => setPeriod(e.target.value as typeof period)}>
            <option value="week">This week</option>
            <option value="month">This month</option>
            <option value="all">All time</option>
          </select>
        </div>
        {leaders.length === 0 ? <p className="text-white/60">No scores yet. Finish a game to appear here.</p> : (
          <ol className="space-y-2">
            {leaders.map((r, i) => (
              <li key={r.user_id} className="flex items-center gap-3 rounded-xl bg-ink/60 px-3 py-2">
                <span className="w-6 text-center font-bold text-lime">{i + 1}</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold">{r.display_name}</p>
                  <p className="text-xs text-white/55">{r.rounds_played} rounds · {r.game_wins} wins · {r.bluff_points} bluff pts</p>
                </div>
                <span className="font-bold">{r.total_points}</span>
              </li>
            ))}
          </ol>
        )}
      </Card>

      {personality.length > 0 && (
        <Card className="space-y-2">
          <h2 className="font-display text-xl font-bold">Club personality</h2>
          <ul className="space-y-2 text-sm">
            {personality.map((p) => (
              <li key={p.label}><span className="font-semibold text-lime">{p.label}:</span> {p.username} <span className="text-white/60">({p.detail})</span></li>
            ))}
          </ul>
        </Card>
      )}

      <Card className="space-y-3">
        <h2 className="font-display text-xl font-bold">Answer vault</h2>
        <input className={inputClass} placeholder="Search answers" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search answers" />
        {vault.length === 0 ? <p className="text-white/60">Revealed answers from finished games appear here.</p> : (
          <ul className="space-y-3">
            {vault.map((v) => (
              <li key={v.answer_id} className="rounded-xl bg-ink/60 p-3">
                <p className="text-sm text-white/55">{v.prompt}</p>
                <p className="mt-1">“{v.body}”</p>
                <p className="mt-1 text-xs text-white/50">— {v.author_name} · {v.votes} votes</p>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="space-y-3">
        <h2 className="font-display text-xl font-bold">Club settings</h2>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button variant="ghost" className="flex-1" onClick={() => run(() => supabase.rpc("leave_club", { p_club_id: clubId }), () => router.push("/clubs"))}>Leave club</Button>
          {isOwner && (
            <Button variant="danger" className="flex-1" onClick={() => {
              if (window.confirm("Delete this club and its history? This cannot be undone.")) {
                run(() => supabase.rpc("delete_club", { p_club_id: clubId }), () => router.push("/clubs"));
              }
            }}>Delete club</Button>
          )}
        </div>
      </Card>
    </div>
  );
}
