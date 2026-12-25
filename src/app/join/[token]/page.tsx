"use client";

import { use, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, Card, Loading, Notice } from "@/components/ui";
import { getBrowserClient } from "@/lib/supabase/browser";
import { inviteTokenSchema } from "@/lib/validation/schemas";
import { friendlyError } from "@/lib/errors";

interface Preview { ok: boolean; error?: string; club_name?: string; member_count?: number; already_member?: boolean }

export default function JoinPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const router = useRouter();
  const tokenValid = inviteTokenSchema.safeParse(token).success;
  const [loaded, setLoaded] = useState<Preview | null>(null);
  const preview: Preview | null = tokenValid ? loaded : { ok: false, error: "invite_invalid" };
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const supabase = getBrowserClient();
    if (!tokenValid) return;
    (async () => {
      const { data: auth } = await supabase.auth.getUser();
      setSignedIn(!!auth.user);
      if (!auth.user) window.localStorage.setItem("lore_pending_invite", token);
      const { data, error: err } = await supabase.rpc("preview_club_invite", { p_token: token });
      if (err) setError(friendlyError(err));
      setLoaded(data as Preview);
    })();
  }, [token, tokenValid]);

  async function join() {
    setBusy(true);
    setError(null);
    const { data, error: err } = await getBrowserClient().rpc("join_club_by_token", { p_token: token });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    const result = data as { ok: boolean; club_id?: string; error?: string };
    if (!result.ok || !result.club_id) return setError(friendlyError(result.error));
    window.localStorage.removeItem("lore_pending_invite");
    router.replace(`/clubs/${result.club_id}`);
  }

  if (!preview) return <Loading />;

  return (
    <div className="flex flex-1 flex-col justify-center gap-6 py-8">
      <h1 className="font-display text-3xl font-extrabold">Club invitation</h1>
      <Card className="space-y-4">
        {!preview.ok ? (
          <Notice tone="error">This invitation link is invalid or has expired. Ask for a new one.</Notice>
        ) : (
          <>
            <p className="text-lg">Join <strong>{preview.club_name}</strong> · {preview.member_count} members</p>
            {preview.already_member && <Notice tone="info">You are already a member.</Notice>}
          </>
        )}
        {error && <Notice tone="error">{error}</Notice>}
        {preview.ok && signedIn === false && (
          <Link href="/login" className="flex min-h-12 items-center justify-center rounded-xl bg-lime font-bold text-ink">Log in to join</Link>
        )}
        {preview.ok && signedIn && (
          <Button className="w-full" onClick={join} disabled={busy}>{busy ? "Joining…" : preview.already_member ? "Open club" : "Join club"}</Button>
        )}
      </Card>
    </div>
  );
}
