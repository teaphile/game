// Spins up a real PostgreSQL 17 server (embedded, via npm) and applies the
// repository migrations in order. A minimal `auth` schema and the Supabase
// roles are provided so the migrations run unmodified.
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";
import { readFileSync, readdirSync, rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const migrationsDir = join(root, "supabase/migrations");

export async function startDatabase() {
  const port = 54300 + Math.floor(Math.random() * 500);
  const dataDir = mkdtempSync(join(tmpdir(), "lc-pg-"));
  const ep = new EmbeddedPostgres({
    databaseDir: dataDir, user: "postgres", password: "postgres-test", port, persistent: false,
    onLog: () => {}, onError: () => {},
  });
  await ep.initialise();
  await ep.start();

  const admin = new pg.Client({ host: "127.0.0.1", port, user: "postgres", password: "postgres-test", database: "postgres" });
  await admin.connect();
  await admin.query(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    create schema extensions;
    create extension pgcrypto with schema extensions;
    create schema auth;
    create table auth.users (
      id uuid primary key default gen_random_uuid(),
      email text unique,
      created_at timestamptz default now()
    );
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema public, auth, extensions to anon, authenticated, service_role;
    grant execute on all functions in schema extensions to anon, authenticated, service_role;
    grant select, insert, update, delete on auth.users to authenticated;
    grant select, insert, update, delete on auth.users to postgres;
  `);
  for (const file of readdirSync(migrationsDir).sort()) {
    await admin.query(readFileSync(join(migrationsDir, file), "utf8"));
  }
  await admin.query("grant usage on schema public to anon, authenticated");

  return {
    admin,
    async stop() {
      await admin.end();
      await ep.stop();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

// Runs a statement as a signed-in Supabase user (role + JWT subject claim).
export async function as(client, userId, sql, params = []) {
  await client.query("reset role");
  await client.query("select set_config('request.jwt.claim.sub', $1, false)", [userId ?? ""]);
  await client.query(userId ? "set role authenticated" : "set role anon");
  try {
    return await client.query(sql, params);
  } finally {
    await client.query("reset role");
  }
}

export async function asRpc(client, userId, sql, params = []) {
  return (await as(client, userId, sql, params)).rows;
}

export async function expectFail(promise, pattern) {
  try {
    await promise;
  } catch (err) {
    if (pattern && !new RegExp(pattern).test(err.message)) {
      throw new Error(`expected error matching ${pattern}, got: ${err.message}`);
    }
    return err.message;
  }
  throw new Error(`expected failure ${pattern ?? ""} but the call succeeded`);
}
