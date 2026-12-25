# LORE CLUB

A mobile-first, multiplayer social party game for private friend groups (3–8 players).
Everyone answers the same prompt, guesses who wrote which anonymous answer, votes for the
funniest one, then watches the reveal. Clubs keep a leaderboard, a personality summary and
a searchable archive of revealed answers ("LORE Vault").

- **Modes:** Classic (3, 5 or 7 rounds) and Blitz (3 rounds, shorter timers).
- **Question bank:** 120 curated prompts (60 English, 60 Hinglish) in `src/data/prompts/questions.json`. No AI APIs generate questions.
- **Scoring:** correct guesses, fooled players, mystery bonus, funniest-answer vote, perfect detective. Scored once per round by the database.
- **Anonymity:** enforced in Postgres (RLS and the `get_game_state` read model), not only in the UI.
- **PWA:** installable manifest, offline page and an app-shell service worker. Live game data is never cached.

## Stack

- Next.js 16 (App Router) and React 19, TypeScript, Tailwind CSS v4
- Supabase: Auth (email and password), Postgres with Row Level Security, and security-definer RPCs
- Vitest for unit tests, `node:test` with an embedded PostgreSQL 17 for database tests

## Local development

```bash
npm install
cp .env.example .env.local      # then fill in the public values below
npm run dev                     # binds 0.0.0.0:3000
```

Required public environment variables (names only; values come from your Supabase project's API settings):

| Name | Purpose |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Browser-safe publishable key |
| `NEXT_PUBLIC_SITE_URL` | Public site origin used for invitation and auth redirects |

Never put a service-role or secret key in this project. None is needed.

## Database

Apply the migrations in `supabase/migrations/` in filename order. They create the schema, RLS policies, RPCs, the question bank and the achievement catalogue.

To regenerate the question-bank seed after editing `src/data/prompts/questions.json`:

```bash
npm run prompts:build
```

## Tests

```bash
npm run lint
npm run typecheck
npm test          # unit tests (Vitest)
npm run test:db   # database behaviour on an embedded PostgreSQL 17 (applies every migration)
npm run build
```

`npm run test:all` runs everything in sequence.

## Deployment

Hosted on Vercel Hobby from the production branch, with the Supabase project in `ap-south-1` (Mumbai) on the Free plan. Set the three public variables above in the Vercel project. In Supabase Auth, set the Site URL to the deployed origin and add `/auth/callback` to the redirect allow-list.

## Cost control (₹0 per month)

LORE CLUB is designed to run entirely on free tiers:

- **No paid APIs or AI services.** Questions come from a static, reviewed bank in the repository.
- **Supabase Free plan.** No paid add-ons are enabled. Free-tier limits apply to database size, monthly active users, bandwidth and Auth email sending. Confirmation emails use Supabase's built-in mailer, which is rate-limited.
- **Vercel Hobby.** No paid team features. Keep the project on the Hobby plan.
- **No paid domain required.** The default `*.vercel.app` address is used unless you add your own.
- **Low request volume.** Game rooms poll the database every 2 seconds only while a player has the room open. Longer polling intervals reduce Supabase usage further.
- **Built-in limits.** Rate limits on answers, guesses, votes, invitations and club creation (see `rate_limits` in the schema) cap abuse and runaway usage.
- **Small data footprint.** Answers are short (180 characters). Clubs are capped at 30 members. Games are capped at 8 players.
- **Data export and deletion.** Members can export and delete their data from Settings, which keeps stored data small.

## Known limitations

- Game updates use polling, not realtime subscriptions, to stay within free-tier limits.
- Email confirmation depends on Supabase's built-in mailer for new accounts.
- Content reports are stored for review. There is no moderator dashboard yet.

## Licence

MIT. See [LICENSE](LICENSE).
