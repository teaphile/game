"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Avatar, Button, Card, Field, Notice, inputClass } from "@/components/ui";
import { AVATAR_OPTIONS } from "@/lib/constants";
import { getBrowserClient } from "@/lib/supabase/browser";
import { displayNameSchema, usernameSchema } from "@/lib/validation/schemas";
import { friendlyError } from "@/lib/errors";
import { useSession } from "@/lib/use-session";

export default function OnboardingPage() {
  const router = useRouter();
  const session = useSession();
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [avatar, setAvatar] = useState<string>("violet");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (session.status === "signed_out") router.replace("/login");
    if (session.status === "ready") router.replace("/clubs");
  }, [session.status, router]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const u = usernameSchema.safeParse(username);
    if (!u.success) return setError(u.error.issues[0]?.message ?? "Check your username.");
    const d = displayNameSchema.safeParse(displayName);
    if (!d.success) return setError(d.error.issues[0]?.message ?? "Check your display name.");
    if (session.status !== "needs_onboarding") return;

    setBusy(true);
    const supabase = getBrowserClient();
    const { error: err } = await supabase
      .from("profiles")
      .update({ username: u.data, display_name: d.data, avatar_key: avatar, onboarded_at: new Date().toISOString() })
      .eq("id", session.user.id);
    setBusy(false);
    if (err) return setError(friendlyError(err, "We could not save your profile. Try a different username."));
    router.replace("/clubs");
    router.refresh();
  }

  return (
    <div className="flex flex-1 flex-col gap-6 py-8">
      <div>
        <h1 className="font-display text-4xl font-extrabold">Pick your player name</h1>
        <p className="mt-2 text-white/70">Your username is what club members see. Your email never leaves Supabase.</p>
      </div>
      <Card>
        <form onSubmit={save} className="space-y-5" noValidate>
          <Field label="Username" hint="3–20 lowercase letters, numbers or underscores.">
            <input className={inputClass} value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required />
          </Field>
          <Field label="Display name">
            <input className={inputClass} value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={40} required />
          </Field>
          <fieldset className="space-y-2">
            <legend className="text-sm font-semibold text-white/85">Avatar colour</legend>
            <div className="grid grid-cols-4 gap-2">
              {AVATAR_OPTIONS.map((a) => (
                <label key={a.key} className={`flex cursor-pointer flex-col items-center gap-1 rounded-xl border p-2 ${avatar === a.key ? "border-lime" : "border-line"}`}>
                  <input type="radio" name="avatar" value={a.key} checked={avatar === a.key} onChange={() => setAvatar(a.key)} className="sr-only" />
                  <Avatar name={displayName || "L"} avatarKey={a.key} />
                  <span className="text-xs">{a.label}</span>
                </label>
              ))}
            </div>
          </fieldset>
          {error && <Notice tone="error">{error}</Notice>}
          <Button type="submit" className="w-full" disabled={busy}>{busy ? "Saving…" : "Let’s play"}</Button>
        </form>
      </Card>
    </div>
  );
}
