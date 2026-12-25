"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, Field, Loading, Notice, inputClass } from "@/components/ui";
import { RequireReady } from "@/components/navigation/require-ready";
import { getBrowserClient } from "@/lib/supabase/browser";
import { clubNameSchema } from "@/lib/validation/schemas";
import { friendlyError } from "@/lib/errors";

interface Membership {
  role: string;
  clubs: { id: string; name: string } | null;
}

export default function ClubsPage() {
  return <RequireReady>{({ user }) => <ClubList userId={user.id} />}</RequireReady>;
}

function ClubList({ userId }: { userId: string }) {
  const router = useRouter();
  const [memberships, setMemberships] = useState<Membership[] | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    const { data, error: err } = await getBrowserClient()
      .from("club_members")
      .select("role, clubs(id, name)")
      .eq("user_id", userId)
      .order("joined_at", { ascending: true });
    if (err) setError(friendlyError(err));
    setMemberships((data as unknown as Membership[]) ?? []);
  }

  useEffect(() => {
    // A player who followed an invite before logging in is sent back to it.
    const pending = window.localStorage.getItem("lore_pending_invite");
    if (pending) {
      window.localStorage.removeItem("lore_pending_invite");
      router.replace(`/join/${pending}`);
      return;
    }
    const first = window.setTimeout(load, 0);
    return () => window.clearTimeout(first);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function createClub(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const parsed = clubNameSchema.safeParse(name);
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Check the name.");
    setBusy(true);
    const { data, error: err } = await getBrowserClient().rpc("create_club", { p_name: parsed.data });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    router.push(`/clubs/${data as string}`);
  }

  return (
    <div className="space-y-6 py-4">
      <h1 className="font-display text-3xl font-extrabold">Your clubs</h1>
      {error && <Notice tone="error">{error}</Notice>}
      {memberships === null ? (
        <Loading />
      ) : memberships.length === 0 ? (
        <Card><p className="text-white/75">No clubs yet. Create one below, or open an invite link from a friend.</p></Card>
      ) : (
        <ul className="space-y-3">
          {memberships.map((m) =>
            m.clubs ? (
              <li key={m.clubs.id}>
                <Link href={`/clubs/${m.clubs.id}`} className="flex min-h-16 items-center justify-between rounded-2xl border border-line bg-panel px-4 py-3 hover:border-violet">
                  <span className="font-bold">{m.clubs.name}</span>
                  <span className="text-sm text-white/60 capitalize">{m.role}</span>
                </Link>
              </li>
            ) : null,
          )}
        </ul>
      )}
      <Card>
        <form onSubmit={createClub} className="space-y-4" noValidate>
          <Field label="Start a new club" hint="You can invite friends with a private link.">
            <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="Thursday Chaos Crew" />
          </Field>
          <Button type="submit" className="w-full" disabled={busy}>{busy ? "Creating…" : "Create club"}</Button>
        </form>
      </Card>
    </div>
  );
}
