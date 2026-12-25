"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, Notice, inputClass, Card } from "@/components/ui";
import { getBrowserClient } from "@/lib/supabase/browser";
import { friendlyError } from "@/lib/errors";

export default function LoginPage() {
  const router = useRouter();
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "info" | "error" | "success"; text: string } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    const supabase = getBrowserClient();
    try {
      if (mode === "signup") {
        const { data, error } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: { emailRedirectTo: `${window.location.origin}/auth/callback` },
        });
        if (error) throw error;
        if (!data.session) {
          setMessage({ tone: "info", text: "Check your email to confirm your account, then log in." });
          return;
        }
      } else {
        const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
        if (error) throw error;
      }
      router.replace("/clubs");
      router.refresh();
    } catch (err) {
      const raw = (err as { message?: string })?.message ?? "";
      setMessage({
        tone: "error",
        text: /invalid login/i.test(raw) ? "Email or password is not right." : friendlyError(err, "We could not log you in. Try again."),
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-1 flex-col justify-center gap-6 py-8">
      <div>
        <h1 className="font-display text-4xl font-extrabold">{mode === "signin" ? "Log in" : "Create account"}</h1>
        <p className="mt-2 text-white/70">Use your email. Your club stays private to its members.</p>
      </div>
      <Card>
        <form onSubmit={submit} className="space-y-4" noValidate>
          <Field label="Email">
            <input className={inputClass} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field label="Password" hint="At least 8 characters.">
            <input
              className={inputClass}
              type="password"
              autoComplete={mode === "signin" ? "current-password" : "new-password"}
              minLength={8}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>
          {message && <Notice tone={message.tone}>{message.text}</Notice>}
          <Button type="submit" className="w-full" disabled={busy}>
            {busy ? "Please wait…" : mode === "signin" ? "Log in" : "Create account"}
          </Button>
        </form>
      </Card>
      <button
        type="button"
        className="min-h-12 text-center text-white/80 underline underline-offset-4"
        onClick={() => {
          setMode(mode === "signin" ? "signup" : "signin");
          setMessage(null);
        }}
      >
        {mode === "signin" ? "New here? Create an account" : "Already have an account? Log in"}
      </button>
    </div>
  );
}
