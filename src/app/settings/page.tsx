"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, Field, Loading, Notice, inputClass } from "@/components/ui";
import { RequireReady } from "@/components/navigation/require-ready";
import { getBrowserClient } from "@/lib/supabase/browser";
import { friendlyError } from "@/lib/errors";

interface Settings { theme: string; sound_enabled: boolean; reduce_motion: boolean; time_capsule_opt_in: boolean }

export default function SettingsPage() {
  return <RequireReady>{({ user }) => <SettingsView userId={user.id} />}</RequireReady>;
}

function SettingsView({ userId }: { userId: string }) {
  const router = useRouter();
  const supabase = getBrowserClient();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [stats, setStats] = useState<Record<string, unknown> | null>(null);
  const [message, setMessage] = useState<{ tone: "info" | "error" | "success"; text: string } | null>(null);
  const [confirmText, setConfirmText] = useState("");

  useEffect(() => {
    (async () => {
      const { data } = await supabase.from("user_settings").select("theme, sound_enabled, reduce_motion, time_capsule_opt_in").eq("user_id", userId).maybeSingle();
      setSettings((data as Settings) ?? { theme: "dark", sound_enabled: true, reduce_motion: false, time_capsule_opt_in: true });
      const { data: s } = await supabase.rpc("my_stats");
      setStats((s as Record<string, unknown>) ?? null);
    })();
  }, [supabase, userId]);

  async function save(patch: Partial<Settings>) {
    if (!settings) return;
    const next = { ...settings, ...patch };
    setSettings(next);
    const { error } = await supabase.from("user_settings").upsert({ user_id: userId, ...next });
    if (error) setMessage({ tone: "error", text: friendlyError(error, "Could not save that setting.") });
  }

  async function exportData() {
    const { data, error } = await supabase.rpc("export_my_data");
    if (error) return setMessage({ tone: "error", text: friendlyError(error) });
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "lore-club-my-data.json";
    a.click();
    URL.revokeObjectURL(url);
  }

  async function deleteAccount() {
    const { error } = await supabase.rpc("delete_my_account", { p_confirm: confirmText });
    if (error) return setMessage({ tone: "error", text: friendlyError(error) });
    await supabase.auth.signOut();
    router.replace("/");
    router.refresh();
  }

  if (!settings) return <Loading />;

  return (
    <div className="space-y-5 py-4">
      <h1 className="font-display text-3xl font-extrabold">Settings</h1>
      {message && <Notice tone={message.tone}>{message.text}</Notice>}

      <Card className="space-y-4">
        <h2 className="font-display text-xl font-bold">Preferences</h2>
        <Toggle label="Sound effects" checked={settings.sound_enabled} onChange={(v) => save({ sound_enabled: v })} />
        <Toggle label="Reduce motion" checked={settings.reduce_motion} onChange={(v) => save({ reduce_motion: v })} />
        <Toggle label="Include my answers in time-capsule reminders" checked={settings.time_capsule_opt_in} onChange={(v) => save({ time_capsule_opt_in: v })} />
      </Card>

      {stats && (
        <Card className="space-y-2">
          <h2 className="font-display text-xl font-bold">My stats</h2>
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div><dt className="text-white/55">Games</dt><dd className="text-xl font-bold">{String(stats.games_played ?? 0)}</dd></div>
            <div><dt className="text-white/55">Points</dt><dd className="text-xl font-bold">{String(stats.total_points ?? 0)}</dd></div>
            <div><dt className="text-white/55">Rounds</dt><dd className="text-xl font-bold">{String(stats.rounds_played ?? 0)}</dd></div>
            <div><dt className="text-white/55">Bluff points</dt><dd className="text-xl font-bold">{String(stats.bluff_points ?? 0)}</dd></div>
          </dl>
        </Card>
      )}

      <Card className="space-y-3">
        <h2 className="font-display text-xl font-bold">Your data</h2>
        <p className="text-sm text-white/65">Download everything LORE CLUB stores about you as JSON.</p>
        <Button variant="ghost" className="w-full" onClick={exportData}>Download my data</Button>
      </Card>

      <Card className="space-y-3 border-ember/40">
        <h2 className="font-display text-xl font-bold">Delete account</h2>
        <p className="text-sm text-white/65">This removes your profile and answers that are linked to you. Type DELETE to confirm.</p>
        <Field label="Type DELETE">
          <input className={inputClass} value={confirmText} onChange={(e) => setConfirmText(e.target.value)} autoComplete="off" />
        </Field>
        <Button variant="danger" className="w-full" disabled={confirmText !== "DELETE"} onClick={deleteAccount}>Delete my account</Button>
      </Card>
    </div>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex min-h-12 cursor-pointer items-center justify-between gap-4">
      <span>{label}</span>
      <input type="checkbox" className="h-6 w-11 accent-lime" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}
