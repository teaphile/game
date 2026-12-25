// Database behaviour tests for LORE CLUB. These run against a real PostgreSQL 17
// instance with the repository migrations applied (see helpers.mjs).
//
// Hand-computed scenario (round 1 of game 1), players A, B, C, D:
//   answers: a(A) b(B) c(C) d(D)
//   guesses:  A: b->C, c->B, d->D   (1 correct)
//             B: a->C, c->A, d->D   (1 correct)
//             C: a->D, b->B, d->A   (1 correct)
//             D: a->A, b->C, c->B   (1 correct)
//   votes:    A->b, B->c, C->d, D->b  => b has 2 votes (sole winner)
//   expected totals: A 4 (det 2, fooled 2), B 6 (det 2, fooled 2, vote 2),
//                    C 7 (det 2, fooled 3, mystery 2), D 3 (det 2, fooled 1)
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { startDatabase, as, asRpc, expectFail } from "./helpers.mjs";

let db;
let admin;
const users = {};

async function makeUser(label, username) {
  const id = randomUUID();
  await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, `${label}@example.test`]);
  await as(admin, id, "update public.profiles set username = $1, display_name = $2, onboarded_at = now() where id = $3",
    [username, username.toUpperCase(), id]);
  users[label] = id;
  return id;
}

async function setDeadlinePast(roundId, column) {
  await admin.query(`update public.game_rounds set ${column} = now() - interval '1 second' where id = $1`, [roundId]);
}

async function currentRound(gameId) {
  const { rows } = await admin.query(
    "select * from public.game_rounds where game_id = $1 order by round_no desc limit 1", [gameId]);
  return rows[0];
}

before(async () => {
  db = await startDatabase();
  admin = db.admin;
  await makeUser("A", "alice_lc");
  await makeUser("B", "bruno_lc");
  await makeUser("C", "chandni_lc");
  await makeUser("D", "dev_lc");
  await makeUser("E", "eesha_lc"); // outsider
});

after(async () => {
  await db?.stop();
});

test("profiles: anon cannot call RPCs or read tables; users only edit their own profile", async () => {
  await expectFail(as(admin, null, "select public.create_club('Nope')"), "permission denied");
  await expectFail(as(admin, null, "select id from public.clubs"), "permission denied");
  const { rowCount } = await as(admin, users.A, "update public.profiles set display_name = 'x' where id = $1", [users.B]);
  assert.equal(rowCount, 0, "RLS must filter other users' profile rows");
  // Score/identity columns are not writable by clients at all.
  await expectFail(
    as(admin, users.A, "update public.profiles set created_at = now() where id = $1", [users.A]),
    "permission denied",
  );
});

test("clubs: creation requires onboarding; only members see club data", async () => {
  const noProfile = randomUUID();
  await admin.query("insert into auth.users (id, email) values ($1, 'noprofile@example.test')", [noProfile]);
  await expectFail(asRpc(admin, noProfile, "select public.create_club('Ghost Club')"), "onboarding_required");

  const [{ create_club: clubId }] = await asRpc(admin, users.A, "select public.create_club('Chai & Chaos') as create_club");
  users.club = clubId;

  const outsider = await as(admin, users.E, "select id from public.clubs where id = $1", [clubId]);
  assert.equal(outsider.rowCount, 0, "non-member must not read club");
  const member = await as(admin, users.A, "select id from public.clubs where id = $1", [clubId]);
  assert.equal(member.rowCount, 1);
  await expectFail(asRpc(admin, users.A, "select public.create_club('x')"), "invalid_club_name");
});

test("invitations: token is hashed, preview/join validate, revoke and expiry are enforced", async () => {
  const [{ rotate_club_invite: inv1 }] = await asRpc(admin, users.A,
    "select public.rotate_club_invite($1, 7) as rotate_club_invite", [users.club]);
  assert.match(inv1.token, /^[0-9a-f]{64}$/);
  const stored = await admin.query("select token_hash from public.club_invites where club_id = $1 and revoked_at is null", [users.club]);
  assert.equal(stored.rowCount, 1);
  assert.notEqual(stored.rows[0].token_hash, inv1.token, "raw token must never be stored");

  // Outsider can preview before joining but sees only the name and count.
  const [{ preview_club_invite: p }] = await asRpc(admin, users.E,
    "select public.preview_club_invite($1) as preview_club_invite", [inv1.token]);
  assert.equal(p.club_name, "Chai & Chaos");
  assert.equal(p.already_member, false);
  assert.equal(Object.keys(p).includes("club_id"), false);

  const bad = (await asRpc(admin, users.E, "select public.join_club_by_token('deadbeef') as r"))[0].r;
  assert.deepEqual(bad, { ok: false, error: "invite_invalid" });

  // Rotation revokes the previous link.
  const [{ rotate_club_invite: inv2 }] = await asRpc(admin, users.A,
    "select public.rotate_club_invite($1, 7) as rotate_club_invite", [users.club]);
  const old = (await asRpc(admin, users.E, "select public.join_club_by_token($1) as r", [inv1.token]))[0].r;
  assert.equal(old.ok, false, "revoked link must not join");

  // Expired links fail.
  await admin.query("update public.club_invites set expires_at = now() - interval '1 minute' where club_id = $1 and revoked_at is null", [users.club]);
  const expired = (await asRpc(admin, users.E, "select public.join_club_by_token($1) as r", [inv2.token]))[0].r;
  assert.equal(expired.ok, false, "expired link must not join");

  // A fresh link works.
  const [{ rotate_club_invite: inv3 }] = await asRpc(admin, users.A,
    "select public.rotate_club_invite($1, 7) as rotate_club_invite", [users.club]);
  for (const u of ["B", "C", "D"]) {
    const ok = (await asRpc(admin, users[u], "select public.join_club_by_token($1) as r", [inv3.token]))[0].r;
    assert.equal(ok.ok, true);
  }

  const members = await as(admin, users.E, "select user_id from public.club_members where club_id = $1", [users.club]);
  assert.equal(members.rowCount, 0, "outsider must not read membership");
  const memberView = await as(admin, users.B, "select user_id from public.club_members where club_id = $1", [users.club]);
  assert.equal(memberView.rowCount, 4);

  // Invite rows are never readable by clients.
  await expectFail(as(admin, users.A, "select token_hash from public.club_invites"), "permission denied");
});

test("profile privacy: co-members see usernames only, never email", async () => {
  const cols = await admin.query(`
    select column_name from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles'`);
  assert.equal(cols.rows.some((r) => r.column_name === "email"), false);
  const visible = await as(admin, users.B, "select username from public.profiles where id = $1", [users.A]);
  assert.equal(visible.rowCount, 1);
  const hidden = await as(admin, users.E, "select username from public.profiles where id = $1", [users.A]);
  assert.equal(hidden.rowCount, 0);
});

test("classic game: lobby rules, readiness and start conditions", async () => {
  await expectFail(asRpc(admin, users.A, "select public.create_game($1, 'classic', 4, 'any')", [users.club]), "invalid_round_count");

  const [{ create_game: game }] = await asRpc(admin, users.A,
    "select public.create_game($1, 'classic', 3, 'any') as create_game", [users.club]);
  users.game = game;

  await expectFail(asRpc(admin, users.A, "select public.create_game($1, 'classic', 5, 'any')", [users.club]), "active_game_exists");

  await asRpc(admin, users.B, "select public.join_game($1)", [game]);
  await asRpc(admin, users.C, "select public.join_game($1)", [game]);
  await asRpc(admin, users.D, "select public.join_game($1)", [game]);
  await asRpc(admin, users.B, "select public.set_ready($1, true)", [game]);
  await asRpc(admin, users.C, "select public.set_ready($1, true)", [game]);

  await expectFail(asRpc(admin, users.A, "select public.start_game($1)", [game]), "players_not_ready");
  await asRpc(admin, users.D, "select public.set_ready($1, true)", [game]);

  // Non-hosts cannot start; hosts can.
  await expectFail(asRpc(admin, users.B, "select public.start_game($1)", [game]), "host_only");

  // Outsider cannot join.
  await expectFail(asRpc(admin, users.E, "select public.join_game($1)", [game]), "game_not_found");

  await asRpc(admin, users.A, "select public.start_game($1)", [game]);
  const round = await currentRound(game);
  assert.equal(round.phase, "answering");
  assert.equal(round.round_no, 1);
  users.r1 = round.id;
});

test("answering: answers are private until guessing; players edit only their own", async () => {
  await asRpc(admin, users.A, "select public.submit_answer($1, $2)", [users.r1, "Main toh platform par hi rehta hoon ab."]);
  await asRpc(admin, users.B, "select public.submit_answer($1, $2)", [users.r1, "Train ki galti thi."]);
  await asRpc(admin, users.C, "select public.submit_answer($1, $2)", [users.r1, "Tum log jao, main kal aa raha hoon."]);

  const bView = await as(admin, users.D, "select body from public.round_answers where round_id = $1", [users.r1]);
  assert.equal(bView.rowCount, 0, "other players' answers must be hidden while answering");
  const bOwners = await as(admin, users.D, "select answer_id from public.round_answer_owners where round_id = $1", [users.r1]);
  assert.equal(bOwners.rowCount, 0);

  // Re-submission edits the same answer, never creates a second one.
  await asRpc(admin, users.A, "select public.submit_answer($1, $2)", [users.r1, "Pehle ticket ke paise wapas karao."]);
  const own = await admin.query("select count(*)::int as n from public.round_answer_owners where round_id = $1", [users.r1]);
  assert.equal(own.rows[0].n, 3, "one owner row per player per round");

  await expectFail(asRpc(admin, users.E, "select public.submit_answer($1, 'sneak')", [users.r1]), "round_not_current|not_active_player");
  await expectFail(asRpc(admin, users.A, "select public.submit_answer($1, $2)", [users.r1, "x".repeat(181)]), "invalid_answer_length");
  await expectFail(as(admin, users.A, "update public.round_answers set body = 'hacked'"), "permission denied");
  await expectFail(as(admin, users.A, "insert into public.round_answers (round_id, body) values ($1, 'x')", [users.r1]), "permission denied");

  // The fourth answer completes the set and moves the round to guessing.
  await asRpc(admin, users.D, "select public.submit_answer($1, $2)", [users.r1, "Ek chai aur ek vaada."]);
  const round = await currentRound(users.game);
  assert.equal(round.phase, "guessing");
  assert.ok(round.guess_deadline);

  // Display order is randomised and complete.
  const orders = await admin.query("select display_no from public.round_answers where round_id = $1 order by display_no", [users.r1]);
  assert.deepEqual(orders.rows.map((r) => r.display_no), [1, 2, 3, 4]);
  users.answers = Object.fromEntries((await admin.query(
    "select a.id, o.user_id from public.round_answers a join public.round_answer_owners o on o.answer_id = a.id where a.round_id = $1",
    [users.r1])).rows.map((r) => [r.user_id, r.id]));
});

test("guessing: one-to-one, cannot guess own answer, anonymity holds until reveal", async () => {
  const A = users.A, B = users.B, C = users.C, D = users.D;
  const ans = users.answers;

  // Visible board for A: other three answers, no authors.
  const board = await asRpc(admin, A, "select public.get_game_state($1) as s", [users.game]);
  const state = board[0].s;
  assert.equal(state.answers.length, 4);
  assert.equal(state.candidates.length, 3, "candidates are the other three players");
  assert.ok(!state.candidates.some((c) => c.user_id === A), "cannot pick yourself as an author");
  assert.equal(state.reveal, null, "no reveal before voting closes");
  assert.equal(state.answers.find((a) => a.is_mine).id, ans[A]);
  for (const a of state.answers) {
    assert.equal(a.author, undefined, "author never sent in guessing phase");
  }

  // Direct table access before reveal is blocked for everyone except the owner.
  const ownersAsB = await as(admin, B, "select answer_id from public.round_answer_owners where round_id = $1", [users.r1]);
  assert.equal(ownersAsB.rowCount, 1, "B sees only their own mapping row");
  const guessesAsB = await as(admin, B, "select * from public.round_guesses where round_id = $1", [users.r1]);
  assert.equal(guessesAsB.rowCount, 0);

  const guessJson = (pairs) => JSON.stringify(pairs.map(([answer, author]) => ({ answer_id: ans[users[answer]], author_id: users[author] })));

  // Invalid: missing an answer.
  await expectFail(asRpc(admin, A, "select public.submit_guesses($1, $2::jsonb)", [users.r1,
    guessJson([["B", "C"], ["C", "B"]])]), "incomplete_guesses");
  // Invalid: guessing your own answer.
  await expectFail(asRpc(admin, A, "select public.submit_guesses($1, $2::jsonb)", [users.r1,
    guessJson([["A", "B"], ["B", "C"], ["C", "D"]])]), "invalid_guesses");
  // Invalid: same author twice.
  await expectFail(asRpc(admin, A, "select public.submit_guesses($1, $2::jsonb)", [users.r1,
    guessJson([["B", "C"], ["C", "C"], ["D", "D"]])]), "invalid_guesses");
  // Invalid: self as author.
  await expectFail(asRpc(admin, A, "select public.submit_guesses($1, $2::jsonb)", [users.r1,
    guessJson([["B", "A"], ["C", "B"], ["D", "C"]])]), "invalid_guesses");

  // Valid guess sets (see scenario at top of file).
  await asRpc(admin, A, "select public.submit_guesses($1, $2::jsonb)", [users.r1, guessJson([["B", "C"], ["C", "B"], ["D", "D"]])]);
  await asRpc(admin, B, "select public.submit_guesses($1, $2::jsonb)", [users.r1, guessJson([["A", "C"], ["C", "A"], ["D", "D"]])]);
  await asRpc(admin, C, "select public.submit_guesses($1, $2::jsonb)", [users.r1, guessJson([["A", "D"], ["B", "B"], ["D", "A"]])]);

  // Still waiting on D: round stays in guessing.
  assert.equal((await currentRound(users.game)).phase, "guessing");

  // Guesses are private to their owner until reveal.
  const cGuesses = await as(admin, A, "select * from public.round_guesses where round_id = $1 and guesser_id <> $2", [users.r1, A]);
  assert.equal(cGuesses.rowCount, 0);

  await asRpc(admin, D, "select public.submit_guesses($1, $2::jsonb)", [users.r1, guessJson([["A", "A"], ["B", "C"], ["C", "B"]])]);
  assert.equal((await currentRound(users.game)).phase, "voting", "all guesses in: auto-advance to voting");
});

test("voting: no self-votes, one vote per player, votes secret until reveal", async () => {
  const ans = users.answers;
  await expectFail(asRpc(admin, users.A, "select public.submit_vote($1, $2)", [users.r1, ans[users.A]]), "cannot_vote_own_answer");
  await asRpc(admin, users.A, "select public.submit_vote($1, $2)", [users.r1, ans[users.B]]);
  await asRpc(admin, users.A, "select public.submit_vote($1, $2)", [users.r1, ans[users.B]]); // idempotent change
  const count = await admin.query("select count(*)::int n from public.round_votes where round_id = $1 and voter_id = $2", [users.r1, users.A]);
  assert.equal(count.rows[0].n, 1, "one vote per player");

  // A has voted but B has not: B must not see A's vote while voting is open.
  const others = await as(admin, users.B, "select voter_id from public.round_votes where round_id = $1", [users.r1]);
  assert.equal(others.rowCount, 0, "votes are secret until reveal");

  await asRpc(admin, users.B, "select public.submit_vote($1, $2)", [users.r1, ans[users.C]]);
  await asRpc(admin, users.C, "select public.submit_vote($1, $2)", [users.r1, ans[users.D]]);
  await asRpc(admin, users.D, "select public.submit_vote($1, $2)", [users.r1, ans[users.B]]);

  const round = await currentRound(users.game);
  assert.equal(round.phase, "revealing");
});

test("scoring: authoritative totals match the hand-computed scenario", async () => {
  const { rows } = await admin.query(
    "select user_id, detective_points, fooled_points, mystery_points, vote_points, perfect_points, total_points from public.round_scores where round_id = $1",
    [users.r1]);
  const byUser = Object.fromEntries(rows.map((r) => [r.user_id, r]));
  assert.equal(byUser[users.A].detective_points, 2);
  assert.equal(byUser[users.A].fooled_points, 2);
  assert.equal(byUser[users.A].total_points, 4);
  assert.equal(byUser[users.B].vote_points, 2);
  assert.equal(byUser[users.B].total_points, 6);
  assert.equal(byUser[users.C].fooled_points, 3);
  assert.equal(byUser[users.C].mystery_points, 2);
  assert.equal(byUser[users.C].total_points, 7);
  assert.equal(byUser[users.D].fooled_points, 1);
  assert.equal(byUser[users.D].total_points, 3);
  assert.equal(rows.reduce((s, r) => s + r.total_points, 0), 20);
});

test("reveal: authorship and scores are visible; scores cannot be written by clients", async () => {
  const revealed = await as(admin, users.E, "select answer_id from public.round_answer_owners where round_id = $1", [users.r1]);
  assert.equal(revealed.rowCount, 0, "outsiders never see the mapping");

  const bMap = await as(admin, users.B, "select count(*)::int n from public.round_answer_owners where round_id = $1", [users.r1]);
  assert.equal(bMap.rows[0].n, 4, "after reveal, members see the mapping");

  await expectFail(as(admin, users.A, "update public.round_scores set detective_points = 99"), "permission denied");
  await expectFail(as(admin, users.A, "insert into public.round_scores (round_id, user_id) values ($1, $2)", [users.r1, users.A]), "permission denied");
  await expectFail(as(admin, users.A, "insert into public.round_votes (round_id, voter_id, answer_id) values ($1, $2, $3)",
    [users.r1, users.A, users.answers[users.B]]), "permission denied");

  const state = (await asRpc(admin, users.A, "select public.get_game_state($1) as s", [users.game]))[0].s;
  const pts = Object.fromEntries(state.reveal.scores.map((s) => [s.username, s.total]));
  assert.deepEqual(pts, { alice_lc: 4, bruno_lc: 6, chandni_lc: 7, dev_lc: 3 });
  const bruno = state.reveal.answers.find((a) => a.author.username === "bruno_lc");
  assert.deepEqual(bruno.identified_by, ["chandni_lc"], "only C correctly identified B's answer");
  assert.equal(bruno.votes, 2, "two votes for the funniest answer");
  assert.deepEqual(bruno.fooled, ["alice_lc", "dev_lc"]);
});

test("completion of round 1: force reveal starts round 2; stale calls are no-ops", async () => {
  await asRpc(admin, users.B, "select public.advance_game($1, true)", [users.r1]);
  const r2 = await currentRound(users.game);
  assert.equal(r2.round_no, 2);
  assert.equal(r2.phase, "answering");
  users.r2 = r2.id;

  // Replaying the stale round-1 advance must not touch round 2.
  await asRpc(admin, users.C, "select public.advance_game($1, true)", [users.r1]);
  assert.equal((await currentRound(users.game)).id, users.r2);
});

test("void round: fewer than three answers at the deadline voids and continues", async () => {
  await asRpc(admin, users.A, "select public.submit_answer($1, 'Solo bhai')", [users.r2]);
  await asRpc(admin, users.B, "select public.submit_answer($1, 'Dusra jawab')", [users.r2]);
  await setDeadlinePast(users.r2, "answer_deadline");
  await asRpc(admin, users.A, "select public.advance_game($1, false)", [users.r2]);

  const voided = await admin.query("select phase from public.game_rounds where id = $1", [users.r2]);
  assert.equal(voided.rows[0].phase, "void");
  const r3 = await currentRound(users.game);
  assert.equal(r3.round_no, 3);
  assert.equal(r3.phase, "answering");
  users.r3 = r3.id;
});

test("round 3: silence until deadlines passes straight through to reveal with no mystery bonus", async () => {
  for (const u of ["A", "B", "C", "D"]) {
    await asRpc(admin, users[u], "select public.submit_answer($1, $2)", [users.r3, `Jawab ${u}`]);
  }
  assert.equal((await currentRound(users.game)).phase, "guessing");

  await setDeadlinePast(users.r3, "guess_deadline");
  await asRpc(admin, users.A, "select public.advance_game($1, false)", [users.r3]);
  assert.equal((await currentRound(users.game)).phase, "voting");

  await setDeadlinePast(users.r3, "vote_deadline");
  await asRpc(admin, users.A, "select public.advance_game($1, false)", [users.r3]);
  assert.equal((await currentRound(users.game)).phase, "revealing");

  const { rows } = await admin.query("select sum(mystery_points)::int m, sum(total_points)::int t from public.round_scores where round_id = $1", [users.r3]);
  assert.equal(rows[0].m, 0, "no guesses means no mystery bonus");
  assert.equal(rows[0].t, 0, "no guesses and no votes means no points");
});

test("round 3 reveal, then the game completes after three completed rounds and awards achievements", async () => {
  await asRpc(admin, users.A, "select public.advance_game($1, true)", [users.r3]);
  const r4 = await currentRound(users.game);
  assert.equal(r4.round_no, 4);
  users.r4 = r4.id;
  for (const u of ["A", "B", "C", "D"]) {
    await asRpc(admin, users[u], "select public.submit_answer($1, $2)", [users.r4, `Round four ${u}`]);
  }
  await setDeadlinePast(users.r4, "guess_deadline");
  await asRpc(admin, users.A, "select public.advance_game($1, false)", [users.r4]);
  await setDeadlinePast(users.r4, "vote_deadline");
  await asRpc(admin, users.A, "select public.advance_game($1, false)", [users.r4]);
  assert.equal((await currentRound(users.game)).phase, "revealing");
  await asRpc(admin, users.A, "select public.advance_game($1, true)", [users.r4]);

  const game = (await admin.query("select status, completed_at from public.games where id = $1", [users.game])).rows[0];
  assert.equal(game.status, "completed");

  const ach = await admin.query(
    "select achievement_code from public.user_achievements where user_id = $1 order by achievement_code", [users.A]);
  assert.ok(ach.rows.some((r) => r.achievement_code === "first_round"), "first round achievement awarded");

  const stats = (await asRpc(admin, users.A, "select public.my_stats() as s"))[0].s;
  assert.equal(stats.games_played, 1);
  assert.equal(stats.total_points, 4, "round 1 total only: other rounds scored nothing for A");
});

test("leaderboard, vault and personality read from stored results", async () => {
  const board = await asRpc(admin, users.A,
    "select username, total_points from public.club_leaderboard($1, 'all')", [users.club]);
  assert.deepEqual(board.map((r) => [r.username, r.total_points]),
    [["chandni_lc", 7], ["bruno_lc", 6], ["alice_lc", 4], ["dev_lc", 3]]);

  const vault = await asRpc(admin, users.A,
    "select body, author_name, votes from public.club_vault($1, 'top', null, null, null, null, null, 20, 0)", [users.club]);
  assert.equal(vault[0].body, "Train ki galti thi.", "most-voted answer leads");
  assert.equal(vault[0].author_name, "BRUNO_LC");

  const personality = await asRpc(admin, users.A, "select label, username from public.club_personality($1)", [users.club]);
  assert.ok(personality.length >= 1);

  await expectFail(asRpc(admin, users.E, "select * from public.club_leaderboard($1, 'all')", [users.club]), "not_a_member");
});

test("tie and perfect detective in a second classic game", async () => {
  const [{ create_game: g2 }] = await asRpc(admin, users.A,
    "select public.create_game($1, 'classic', 3, 'funny') as create_game", [users.club]);
  users.g2 = g2;
  for (const u of ["B", "C", "D"]) await asRpc(admin, users[u], "select public.join_game($1)", [g2]);
  for (const u of ["B", "C", "D"]) await asRpc(admin, users[u], "select public.set_ready($1, true)", [g2]);
  await asRpc(admin, users.A, "select public.start_game($1)", [g2]);
  const r = await currentRound(g2);
  assert.equal(r.phase, "answering");
  assert.equal(r.round_no, 1);
  const p = await admin.query("select category from public.prompts where id = $1", [r.prompt_id]);
  assert.equal(p.rows[0].category, "funny", "category filter applies to prompt selection");
  users.g2r1 = r.id;

  for (const u of ["A", "B", "C", "D"]) {
    await asRpc(admin, users[u], "select public.submit_answer($1, $2)", [users.g2r1, `g2 answer ${u}`]);
  }
  assert.equal((await currentRound(g2)).phase, "guessing");
  const own = Object.fromEntries((await admin.query(
    "select o.user_id, a.id from public.round_answers a join public.round_answer_owners o on o.answer_id = a.id where a.round_id = $1",
    [users.g2r1])).rows.map((x) => [x.user_id, x.id]));
  // Everyone identifies every other author correctly.
  for (const u of ["A", "B", "C", "D"]) {
    const pairs = ["A", "B", "C", "D"].filter((x) => x !== u).map((x) => ({ answer_id: own[users[x]], author_id: users[x] }));
    await asRpc(admin, users[u], "select public.submit_guesses($1, $2::jsonb)", [users.g2r1, JSON.stringify(pairs)]);
  }
  // Votes: A->B, B->A, C->A, D->B. Tie: A and B get two votes each.
  await asRpc(admin, users.A, "select public.submit_vote($1, $2)", [users.g2r1, own[users.B]]);
  await asRpc(admin, users.B, "select public.submit_vote($1, $2)", [users.g2r1, own[users.A]]);
  await asRpc(admin, users.C, "select public.submit_vote($1, $2)", [users.g2r1, own[users.A]]);
  await asRpc(admin, users.D, "select public.submit_vote($1, $2)", [users.g2r1, own[users.B]]);
  assert.equal((await currentRound(g2)).phase, "revealing");

  const { rows } = await admin.query(
    "select user_id, detective_points, perfect_points, vote_points, total_points from public.round_scores where round_id = $1", [users.g2r1]);
  const byUser = Object.fromEntries(rows.map((x) => [x.user_id, x]));
  for (const u of ["A", "B", "C", "D"]) {
    assert.equal(byUser[users[u]].detective_points, 6, `${u} identified three of three`);
    assert.equal(byUser[users[u]].perfect_points, 2, `${u} perfect detective bonus`);
  }
  assert.equal(byUser[users.A].vote_points, 1, "tied winner gets +1");
  assert.equal(byUser[users.B].vote_points, 1, "tied winner gets +1");
  assert.equal(byUser[users.C].vote_points, 0);
  assert.equal(byUser[users.D].vote_points, 0);
  assert.equal(byUser[users.A].total_points, 9);
  assert.equal(byUser[users.C].total_points, 8);
});

test("cancelled games stop accepting actions and host can cancel a lobby", async () => {
  await asRpc(admin, users.A, "select public.cancel_game($1)", [users.g2]);
  await expectFail(asRpc(admin, users.B, "select public.submit_answer($1, 'late')", [users.g2r1]),
    "round_not_current|game|wrong_phase");
  const g = await admin.query("select status from public.games where id = $1", [users.g2]);
  assert.equal(g.rows[0].status, "cancelled");
});

test("blitz: server-enforced shorter timers, three rounds only", async () => {
  const phaseMatrix = await admin.query(`
    select public.phase_seconds('blitz','answering') a,
           public.phase_seconds('blitz','guessing') g,
           public.phase_seconds('blitz','voting') v,
           public.phase_seconds('classic','answering') ca`);
  assert.deepEqual(phaseMatrix.rows[0], { a: 60, g: 45, v: 25, ca: 150 });
  await expectFail(asRpc(admin, users.A, "select public.create_game($1, 'blitz', 5, 'any')", [users.club]), "invalid_round_count");
  // Blitz with five rounds is rejected at the database level as well.
  await expectFail(admin.query(
    "insert into public.games (club_id, created_by, mode, round_target) values ($1, $2, 'blitz', 5)",
    [users.club, users.A]), "blitz_is_three_rounds");
});

test("account controls: outsider cannot leave/remove; deletion anonymises history and removes the auth user", async () => {
  await expectFail(asRpc(admin, users.B, "select public.remove_club_member($1, $2)", [users.club, users.C]), "owner_only");
  await expectFail(asRpc(admin, users.A, "select public.remove_club_member($1, $2)", [users.club, users.A]), "cannot_remove_self");
  await expectFail(asRpc(admin, users.A, "select public.leave_club($1)", [users.club]), "transfer_ownership_first");

  // D leaves the club voluntarily; their historical answers stay.
  await asRpc(admin, users.D, "select public.leave_club($1)", [users.club]);
  const left = await as(admin, users.D, "select id from public.clubs where id = $1", [users.club]);
  assert.equal(left.rowCount, 0);

  // Export works and contains only the caller's own data.
  const exp = (await asRpc(admin, users.B, "select public.export_my_data() as e"))[0].e;
  assert.equal(exp.profile.username, "bruno_lc");
  assert.ok(exp.answers.length >= 1);
  assert.equal(exp.scores.length >= 1, true);

  await expectFail(asRpc(admin, users.B, "select public.delete_my_account('yes')"), "confirmation_required");
  await asRpc(admin, users.B, "select public.delete_my_account('DELETE')"); // not owner, no in-progress game
  const authRow = await admin.query("select 1 from auth.users where id = $1", [users.B]);
  assert.equal(authRow.rowCount, 0, "auth account removed");
  const anon = await admin.query("select author_name_snapshot, user_id from public.round_answer_owners where round_id = $1 and author_name_snapshot = 'Former member'", [users.r1]);
  assert.equal(anon.rowCount, 1, "authored answer anonymised, not deleted");
  const ans = await admin.query("select count(*)::int n from public.round_answers where round_id = $1", [users.r1]);
  assert.equal(ans.rows[0].n, 4, "round history intact");
});

test("reports: members can report answers; cannot report own; reporter sees only their reports", async () => {
  const answerOfC = users.answers[users.C];
  await asRpc(admin, users.A, "select public.report_content('answer', $1, null, 'offensive', 'test')", [answerOfC]);
  await expectFail(asRpc(admin, users.C, "select public.report_content('answer', $1, null, 'other', null)", [users.answers[users.C]]), "cannot_report_own_answer");
  await expectFail(asRpc(admin, users.A, "select public.report_content('answer', $1, null, 'bad_reason', null)", [answerOfC]), "invalid_reason");
  const mine = await as(admin, users.A, "select count(*)::int n from public.content_reports");
  assert.equal(mine.rows[0].n, 1);
  const others = await as(admin, users.C, "select count(*)::int n from public.content_reports");
  assert.equal(others.rows[0].n, 0);
});

test("rate limits: repeated invite lookups from one account are throttled", async () => {
  let hit = null;
  for (let i = 0; i < 60 && !hit; i++) {
    try {
      const r = (await asRpc(admin, users.E, "select public.preview_club_invite('0000') as r"))[0].r;
      assert.equal(r.ok, false);
    } catch (e) {
      hit = e.message;
    }
  }
  assert.match(hit ?? "", /rate_limited/, "failed lookups are counted and throttled");
});

test("lobby settings: only the host edits, and only while in the lobby", async () => {
  const [{ create_game: g }] = await asRpc(admin, users.A,
    "select public.create_game($1, 'classic', 5, 'any') as create_game", [users.club]).catch(async () => {
      // Previous game in this club is cancelled/completed; create a fresh one.
      return [];
    });
  if (!g) {
    // Club may still have g2 cancelled and game1 completed; a new lobby must succeed.
    throw new Error("expected a new lobby to be creatable");
  }
  await expectFail(asRpc(admin, users.B, "select public.update_game_settings($1, 'blitz', 3, 'chaos')", [g]), "host_only");
  await expectFail(asRpc(admin, users.A, "select public.update_game_settings($1, 'classic', 4, 'any')", [g]), "invalid_round_count");
  await asRpc(admin, users.A, "select public.update_game_settings($1, 'blitz', 3, 'chaos')", [g]);
  const row = (await admin.query("select mode, round_target, category from public.games where id = $1", [g])).rows[0];
  assert.deepEqual(row, { mode: "blitz", round_target: 3, category: "chaos" });
  await asRpc(admin, users.A, "select public.cancel_game($1)", [g]);
});
